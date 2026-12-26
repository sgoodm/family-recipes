// The "Family recipes" connector: the one way a family member's Claude
// finds, reads, adds and fixes recipes. Every call runs as the person who
// connected it, and stops working the moment they're taken off the family list.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { getMember, searchRecipes, getRecipe, catalogue, listBooks, similarNames, addRecipe, updateRecipe, ratingSummary, rateRecipe, addNote, activity, recentActivity, listMenus, getMenu, saveMenu, deleteMenu } from './recipes.js';

const INSTRUCTIONS = `This is a private family recipe book shared by several households. Use it whenever the person asks about family recipes, wants ideas for meals, or wants to save a recipe for the family.

Reading: call search_recipes (by words, book, category, time, or without gluten/dairy), then get_recipe for the full card. Books are each household's or relative's collection; categories are the usual cookbook sections. A recipe's id is stable: keep it when you copy a recipe into the household's own planner, so it can be matched later.

Adding: when the person gives you a recipe (pasted text, a photo of a card, a web page, a video you've read), format it with the fields add_recipe describes and call add_recipe. Keep amounts and steps as the source gives them; don't invent or "fix" quantities. Put anything unclear or missing in "gaps" and handwritten or personal remarks in "notes". Show the person what you saved, with its link.

Changing: use update_recipe with only the fields that change, and always say why in "reason", naming who suggested it when that isn't the person you're talking to (like "Mike says 150 g, not 135"). The site shows who made each change, when, and what changed, and keeps the previous version.

Notes and ratings: a comment that doesn't change the recipe itself ("doubled it for the party, worked great") goes in add_note. When the person tells you how a recipe turned out, offer to rate it for them with rate_recipe (1 to 5 stars, their own rating). A recipe nobody has rated yet shows as untested, so mention that when suggesting it.

Menus: collections for an occasion, like "Christmas dinner" or "Mike's visit, Dec 19 to 28", kept apart from the books. Build them with save_menu from recipes already in the book (find ids with search_recipes), laid out by day and meal when that helps; anything not in the book (store-bought rolls, takeout night) goes in as a plain text item. Show the person the menu's link.`;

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
const stars = (q) => (q?.n ? `${q.avg} stars from ${q.n} ${q.n === 1 ? 'person' : 'people'}` : 'untested');
const line = (r, q) => `- ${r.name} [id: ${r.id}] (${[r.book, r.category, mins(r.total), r.serves && 'serves ' + r.serves, r.contains?.length && 'contains ' + r.contains.join(', '), stars(q)].filter(Boolean).join('; ')})`;

function card(r, site, act) {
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
    `Link: ${site}/?r=${encodeURIComponent(r.id)}`,
    '', '## Ingredients', ...ings,
    '', '## Steps', ...r.method.map((s, n) => `${n + 1}. ${s}`),
    r.notes?.length ? '\n## Notes\n' + r.notes.map((x) => '- ' + x).join('\n') : '',
    r.gaps?.length ? '\n## Gaps in the original\n' + r.gaps.map((x) => '- ' + x).join('\n') : '',
    '', '## Family ratings', act.ratings.length ? act.ratings.map((x) => `- ${x.name}: ${x.stars} of 5 (${x.at.slice(0, 10)})`).join('\n') : 'Untested: nobody has rated it yet.',
    act.notes.length ? '\n## Family notes (newest first)\n' + act.notes.slice(0, 20).map((x) => `- ${x.name}, ${x.at.slice(0, 10)}: ${x.text}`).join('\n') : '',
    act.changes.length ? '\n## Recent changes\n' + act.changes.slice(0, 5).map((x) => `- ${x.at.slice(0, 10)} ${x.name} ${x.kind}${x.reason ? ' (' + x.reason + ')' : ''}${x.details.length ? ': ' + x.details.join('; ') : ''}`).join('\n') : '',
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
      min_stars: z.number().min(1).max(5).optional().describe('Only recipes the family rates this well on average, like 4.'),
      untested: z.boolean().optional().describe('Only recipes nobody has rated yet.'),
      sort: z.enum(['best_match', 'best_rated', 'newest']).optional().describe('Default best_match.'),
    },
    annotations: { readOnlyHint: true },
  }, async (a) => {
    const ratings = await ratingSummary(db, member.email);
    const { total, recipes } = await searchRecipes(db, { query: a.query, book: a.book, category: a.category, without: a.without || [], maxMinutes: a.max_minutes, limit: a.limit || 25,
      ratings, minStars: a.min_stars, untested: a.untested, sort: a.sort });
    if (!total) return ok('No recipes match. Try fewer or different words, or list_books_and_categories to see what is there.');
    return ok(`${total} match${total === 1 ? '' : 'es'}${total > recipes.length ? `, showing ${recipes.length}` : ''}:\n` + recipes.map((r) => line(r, ratings.get(r.id))).join('\n'));
  });

  server.registerTool('whats_new', {
    title: "What's new in the family book",
    description: 'The latest things the family did, newest first: recipes added or changed (with the reason), notes, ratings and menus. Use when the person asks what is new, what others have been cooking, or for fresh ideas.',
    inputSchema: { days: z.number().optional().describe('How far back, default 30.'), limit: z.number().optional().describe('Default 20, at most 100.') },
    annotations: { readOnlyHint: true },
  }, async (a) => {
    const list = await recentActivity(db, { days: a.days || 30, limit: a.limit || 20 });
    if (!list.length) return ok(`Nothing new in the last ${a.days || 30} days.`);
    const what = (x) => ({
      added: `added ${x.title} [id: ${x.id}]`, changed: `changed ${x.title} [id: ${x.id}]${x.text ? ` (${x.text})` : ''}`,
      note: `left a note on ${x.title} [id: ${x.id}]: ${x.text}`, rating: `rated ${x.title} [id: ${x.id}] ${x.stars} of 5`,
      menu: `updated the menu ${x.title} [menu id: ${x.id}]`,
    }[x.type]);
    return ok(list.map((x) => `- ${x.at.slice(0, 10)} ${x.name} ${what(x)}`).join('\n'));
  });

  server.registerTool('get_recipe', {
    title: 'Get a recipe',
    description: "The full recipe card by id: ingredients, steps, notes, gaps, source, each family member's rating, family notes, recent changes, a link to it on the family site, and the recipe as JSON.",
    inputSchema: { id: z.string() },
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    const r = await getRecipe(db, id);
    return r ? ok(card(r, site, await activity(db, id, member.email))) : fail(`No recipe with id "${id}". Use search_recipes to find it.`);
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
      return ok(`Saved "${r.name}" to ${r.book} / ${r.category}.\nid: ${r.id}\nLink: ${site}/?r=${encodeURIComponent(r.id)}`);
    } catch (e) { return fail('Not saved: ' + e.message); }
  });

  server.registerTool('update_recipe', {
    title: 'Change a recipe',
    description: 'Change an existing recipe. Send only the fields that change; a list field (ingredients, method, notes, gaps, contains) replaces the whole list, so send the full new list. Say why in "reason". The site records who changed it, when and what changed, and keeps the previous version.',
    inputSchema: {
      id: z.string(),
      reason: z.string().describe('Why, in a short sentence, naming who suggested it if that is not the person you are talking to. Like "Mike says 150 g of flour, not 135" or "fixed a typo in step 3".'),
      ...Object.fromEntries(Object.entries(recipeFields).map(([k, v]) => [k, v.optional()])),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async ({ id, reason, ...changes }) => {
    for (const k of Object.keys(changes)) if (changes[k] === undefined) delete changes[k];
    if (!Object.keys(changes).length) return fail('Nothing to change was sent.');
    try {
      const r = await updateRecipe(db, id, changes, member, reason);
      return ok(`Updated "${r.name}". Recorded as changed by ${member.name}${reason ? ' (' + reason + ')' : ''}:\n${r.details.map((d) => '- ' + d).join('\n')}\nLink: ${site}/?r=${encodeURIComponent(r.id)}`);
    } catch (e) { return fail('Not changed: ' + e.message); }
  });

  server.registerTool('add_note', {
    title: 'Add a note to a recipe',
    description: 'Leave a family note on a recipe, signed with this person\'s name and the date: how it went, a tip, a swap someone tried. For a correction to the recipe itself, use update_recipe instead.',
    inputSchema: { id: z.string(), text: z.string().describe('The note, in the person\'s words. If it came from someone else, say so, like "Mike: better the next day".') },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async ({ id, text }) => {
    try {
      await addNote(db, id, text, member);
      return ok(`Note added to ${id} as ${member.name}.\nLink: ${site}/?r=${encodeURIComponent(id)}`);
    } catch (e) { return fail('Not added: ' + e.message); }
  });

  server.registerTool('rate_recipe', {
    title: 'Rate a recipe',
    description: "Set this person's own rating of a recipe, 1 to 5 stars (0 clears it). Only when the person says how it turned out or asks to rate it. Recipes nobody has rated show as untested.",
    inputSchema: { id: z.string(), stars: z.number().int().min(0).max(5) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  }, async ({ id, stars }) => {
    try {
      const r = await rateRecipe(db, id, stars, member);
      return ok(r.stars ? `Rated ${id} ${r.stars} of 5 for ${member.name}.` : `Cleared ${member.name}'s rating of ${id}.`);
    } catch (e) { return fail('Not rated: ' + e.message); }
  });

  const menuText = (m) => [
    `# ${m.name}`, `id: ${m.id} · made by ${m.createdBy}${m.updatedBy !== m.createdBy ? `, last changed by ${m.updatedBy}` : ''} · ${m.updatedAt.slice(0, 10)}`,
    m.description, `Link: ${site}/?m=${encodeURIComponent(m.id)}`, '',
    ...m.items.map((i) => `- ${[i.day, i.meal].filter(Boolean).join(', ')}${i.day || i.meal ? ': ' : ''}${i.recipeId ? `${i.recipeName || '(recipe no longer in the book)'} [id: ${i.recipeId}]` : i.text}${i.note ? ` (${i.note})` : ''}`),
  ].filter((x) => x !== '').join('\n');

  server.registerTool('list_menus', {
    title: 'List menus',
    description: 'Every family menu (Christmas dinner, a visit, a party) with its id, who made it and how many items it has.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    const list = await listMenus(db);
    return ok(list.length ? list.map((m) => `- ${m.name} [id: ${m.id}] (${m.items} items; by ${m.createdBy}; changed ${m.updatedAt.slice(0, 10)})`).join('\n') : 'No menus yet. Make one with save_menu.');
  });

  server.registerTool('get_menu', {
    title: 'Get a menu',
    description: 'One menu with every item in order, by day and meal, with recipe ids.',
    inputSchema: { id: z.string() },
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    const m = await getMenu(db, id);
    return m ? ok(menuText(m)) : fail(`No menu with id "${id}". Use list_menus.`);
  });

  server.registerTool('save_menu', {
    title: 'Create or change a menu',
    description: 'Create a menu (leave out id) or change one (give its id). "items" replaces the whole list, in order, so send the full list when changing it; leave items out to change only the name or description.',
    inputSchema: {
      id: z.string().optional().describe('An existing menu id, to change it. Leave out to create a new menu.'),
      name: z.string().optional().describe('Like "Christmas dinner 2026" or "Mike\'s visit, Dec 19 to 28". Needed for a new menu.'),
      description: z.string().optional().describe('A line about the occasion: who is coming, dietary needs.'),
      items: z.array(z.object({
        day: z.string().optional().describe('Like "Christmas Eve", "Sat Dec 19" or "Day 1". Leave out for a single-meal menu.'),
        meal: z.string().optional().describe('Like "Dinner", "Breakfast", "Appetizer", "Side", "Dessert".'),
        recipe_id: z.string().optional().describe('A family recipe id from search_recipes.'),
        text: z.string().optional().describe('Instead of recipe_id, for something not in the book, like "store-bought rolls".'),
        note: z.string().optional().describe('Like "double it", "Kathy is bringing this", "leftovers".'),
      })).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async (a) => {
    try {
      const m = await saveMenu(db, a, member);
      return ok((a.id ? 'Updated' : 'Created') + ' the menu.\n\n' + menuText(m));
    } catch (e) { return fail('Not saved: ' + e.message); }
  });

  server.registerTool('delete_menu', {
    title: 'Delete a menu',
    description: 'Remove a menu (the recipes on it stay in the book). Only when the person asks; confirm which menu first.',
    inputSchema: { id: z.string() },
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ id }) => {
    const m = await getMenu(db, id);
    if (!m) return fail(`No menu with id "${id}".`);
    await deleteMenu(db, id);
    return ok(`Deleted the menu "${m.name}". The recipes on it are still in the book.`);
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
