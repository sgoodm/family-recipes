// The "Family recipes" connector: the one way a family member's Claude
// finds, reads, adds and fixes recipes. Every call runs as the person who
// connected it, and stops working the moment they're taken off the family list.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { getMember, searchRecipes, getRecipe, catalogue, listBooks, similarNames, addRecipe, updateRecipe } from './recipes.js';

const INSTRUCTIONS = `This is a private family recipe book shared by several households. Use it whenever the person asks about family recipes, wants ideas for meals, or wants to save a recipe for the family.

Reading: call search_recipes (by words, book, category, time, or without gluten/dairy), then get_recipe for the full card. Books are each household's or relative's collection; categories are the usual cookbook sections. A recipe's id is stable: keep it when you copy a recipe into the household's own planner, so it can be matched later.

Adding: when the person gives you a recipe (pasted text, a photo of a card, a web page, a video you've read), format it with the fields add_recipe describes and call add_recipe. Keep amounts and steps as the source gives them; don't invent or "fix" quantities. Put anything unclear or missing in "gaps" and handwritten or personal remarks in "notes". Show the person what you saved, with its link.

Changing: use update_recipe with only the fields that change. Every change keeps the previous version.`;

const ingredient = z.object({
  amount: z.string().optional().describe('Exactly as written, like "1 1/2 cups" or "2 (15 oz) cans". Empty for "salt to taste"-style lines.'),
  name: z.string().describe('The ingredient, like "yellow onion".'),
  prep: z.string().optional().describe('Prep or notes, like "diced" or "room temperature".'),
  group: z.string().optional().describe('Section heading when the recipe has parts, like "Sauce" or "Topping". Same value for every ingredient in that part.'),
});

const recipeFields = {
  name: z.string().describe('Recipe title, in title case.'),
  book: z.string().optional().describe("Which book it goes in. Leave out to use the person's own household book."),
  category: z.string().describe('One of the categories list_books_and_categories returns, unless none fits.'),
  serves: z.string().optional().describe('Like "4" or "6 to 8".'),
  total: z.number().optional().describe('Total time in minutes, if the source gives it or it can be added up from the steps.'),
  hands: z.number().optional().describe('Hands-on time in minutes, if known.'),
  ingredients: z.array(ingredient).describe('In the order the source lists them.'),
  method: z.array(z.string()).describe('One string per step, in order, without step numbers.'),
  notes: z.array(z.string()).optional().describe('Tips, swaps, handwritten remarks, who loves it.'),
  gaps: z.array(z.string()).optional().describe('Anything missing or unclear in the source, so the family knows what was guessed.'),
  contains: z.array(z.enum(['gluten', 'dairy'])).optional().describe('List "gluten" if any ingredient has wheat, barley, rye or regular pasta/bread/flour; "dairy" for milk, cheese, cream, yogurt or butter.'),
  source: z.string().optional().describe('Where it came from: "Grandma Jo\'s card", a cookbook, or the web page URL.'),
};

const ok = (text) => ({ content: [{ type: 'text', text }] });
const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });

const mins = (m) => (m ? (m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ' ' + (m % 60) + ' min' : ''}`) : '');
const line = (r) => `- ${r.name} [id: ${r.id}] (${[r.book, r.category, mins(r.total), r.serves && 'serves ' + r.serves, r.contains?.length && 'contains ' + r.contains.join(', ')].filter(Boolean).join('; ')})`;

function card(r, site) {
  let g = '';
  const ings = r.ingredients.map((i) => {
    const head = i.group && i.group !== g ? `\n${(g = i.group)}:\n` : '';
    return head + `- ${[i.amount, i.name].filter(Boolean).join(' ')}${i.prep ? ', ' + i.prep : ''}`;
  });
  return [
    `# ${r.name}`,
    `id: ${r.id} · ${r.book} · ${r.category}`,
    [r.serves && `Serves ${r.serves}`, r.total && `Total ${mins(r.total)}`, r.hands && `Hands-on ${mins(r.hands)}`].filter(Boolean).join(' · '),
    r.contains?.length ? `Contains: ${r.contains.join(', ')}` : '',
    r.source ? `From: ${r.source}` : '',
    r.addedBy ? `Added by: ${r.addedBy}` : '',
    `Link: ${site}/#r-${r.id}`,
    '', '## Ingredients', ...ings,
    '', '## Steps', ...r.method.map((s, n) => `${n + 1}. ${s}`),
    r.notes?.length ? '\n## Notes\n' + r.notes.map((x) => '- ' + x).join('\n') : '',
    r.gaps?.length ? '\n## Gaps in the original\n' + r.gaps.map((x) => '- ' + x).join('\n') : '',
    '', '```json', JSON.stringify(r), '```',
  ].join('\n').replace(/\n{3,}/g, '\n\n');
}

function buildServer(env, member) {
  const db = env.DB;
  const site = (env.SITE_URL || '').replace(/\/$/, '');
  const server = new McpServer({ name: 'family-recipes', version: '1.0.0' }, { instructions: INSTRUCTIONS });

  server.registerTool('list_books_and_categories', {
    title: 'List books and categories',
    description: "Every book and category in the family recipe book with recipe counts, plus which book this person adds to. Call this before adding a recipe, to pick the right category.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    const [rows, books] = await Promise.all([catalogue(db), listBooks(db)]);
    const out = [`Signed in as ${member.name}${member.household ? ' (' + member.household + ')' : ''}. New recipes go in: ${member.book || '(no default book set; ask which book)'}.`, ''];
    for (const b of books) {
      out.push(`${b.name}:${b.count ? '' : ' (no recipes yet)'}`);
      for (const r of rows.filter((x) => x.book === b.name)) out.push(`  - ${r.category} (${r.n})`);
    }
    const cats = [...new Set(rows.map((r) => r.category))].sort();
    out.push('', `Categories in use: ${cats.join('; ')}.`);
    return ok(out.join('\n'));
  });

  server.registerTool('search_recipes', {
    title: 'Search recipes',
    description: 'Find family recipes. All words in "query" must appear in the name, ingredients, notes or source. Combine with book, category, time and diet filters. Returns names and ids; call get_recipe for the full card.',
    inputSchema: {
      query: z.string().optional().describe('Words to look for, like "chicken lemon" or "lentil".'),
      book: z.string().optional(),
      category: z.string().optional(),
      without: z.array(z.enum(['gluten', 'dairy'])).optional().describe('Leave out recipes that contain these.'),
      max_minutes: z.number().optional().describe('Only recipes whose total time is known and at most this.'),
      limit: z.number().optional().describe('Default 25, at most 100.'),
    },
    annotations: { readOnlyHint: true },
  }, async (a) => {
    const { total, recipes } = await searchRecipes(db, { query: a.query, book: a.book, category: a.category, without: a.without || [], maxMinutes: a.max_minutes, limit: a.limit || 25 });
    if (!total) return ok('No recipes match. Try fewer or different words, or list_books_and_categories to see what is there.');
    return ok(`${total} match${total === 1 ? '' : 'es'}${total > recipes.length ? `, showing ${recipes.length}` : ''}:\n` + recipes.map(line).join('\n'));
  });

  server.registerTool('get_recipe', {
    title: 'Get a recipe',
    description: 'The full recipe card by id: ingredients, steps, notes, gaps, source, a link to it on the family site, and the same recipe as JSON.',
    inputSchema: { id: z.string() },
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    const r = await getRecipe(db, id);
    return r ? ok(card(r, site)) : fail(`No recipe with id "${id}". Use search_recipes to find it.`);
  });

  server.registerTool('add_recipe', {
    title: 'Add a recipe',
    description: 'Save a new recipe to the family book. Format it faithfully from the source (see the field descriptions). If a recipe with a very similar name exists, this refuses and lists it; check with the person, then call again with allow_similar true if it really is different.',
    inputSchema: { ...recipeFields, allow_similar: z.boolean().optional().describe('Set true only after confirming it is not a duplicate.') },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async ({ allow_similar, ...input }) => {
    input.book ||= member.book;
    if (!input.book) return fail('Which book should this go in? Ask the person (list_books_and_categories shows the books), then call again with "book".');
    if (!allow_similar) {
      const similar = await similarNames(db, input.name);
      if (similar.length) return fail(`Not saved yet. These look similar:\n${similar.slice(0, 8).map((s) => `- ${s.name} [id: ${s.id}] in ${s.book}`).join('\n')}\nIf this is a different recipe, call add_recipe again with allow_similar: true. To change an existing one, use update_recipe.`);
    }
    try {
      const r = await addRecipe(db, input, member);
      return ok(`Saved "${r.name}" to ${r.book} / ${r.category}.\nid: ${r.id}\nLink: ${site}/#r-${r.id}`);
    } catch (e) { return fail('Not saved: ' + e.message); }
  });

  server.registerTool('update_recipe', {
    title: 'Change a recipe',
    description: 'Change an existing recipe. Send only the fields that change; a list field (ingredients, method, notes, gaps, contains) replaces the whole list, so send the full new list. The previous version is kept.',
    inputSchema: { id: z.string(), ...Object.fromEntries(Object.entries(recipeFields).map(([k, v]) => [k, v.optional()])) },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async ({ id, ...changes }) => {
    for (const k of Object.keys(changes)) if (changes[k] === undefined) delete changes[k];
    if (!Object.keys(changes).length) return fail('Nothing to change was sent.');
    try {
      const r = await updateRecipe(db, id, changes, member);
      return ok(`Updated "${r.name}" (${Object.keys(changes).join(', ')}).\nLink: ${site}/#r-${r.id}`);
    } catch (e) { return fail('Not changed: ' + e.message); }
  });

  return server;
}

// The OAuth provider calls this only with a valid token; ctx.props.email is who connected.
export const mcpHandler = {
  async fetch(request, env, ctx) {
    const member = await getMember(env, ctx.props?.email);
    if (!member) {
      return Response.json({ jsonrpc: '2.0', error: { code: -32001, message: 'You are no longer on the family recipe list. Ask the family admin.' }, id: null }, { status: 403 });
    }
    const server = buildServer(env, member);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
