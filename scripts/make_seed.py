"""Turn data/recipes.json into seed.sql for D1.

Usage: python3 scripts/make_seed.py data/recipes.json seed.sql
Then:  npx wrangler d1 execute family-recipes --remote --file=schema.sql
       npx wrangler d1 execute family-recipes --remote --file=seed.sql
"""
import json, sys

def q(s):
    return "'" + str(s).replace("'", "''") + "'"

src, out = sys.argv[1], sys.argv[2]
rows = json.load(open(src, encoding='utf-8'))
with open(out, 'w', encoding='utf-8') as f:
    for n, r in enumerate(rows):
        rid, added_by = r.pop('id'), r.pop('addedBy', '') or ''
        created = (r.get('added') or '2026-11-04') + ' 00:00:' + f'{n % 60:02d}'
        f.write('INSERT OR REPLACE INTO recipes (id, book, category, name, data, added_by, created_at, updated_at) VALUES ('
                + ', '.join(q(x) for x in (rid, r['book'], r['category'], r['name'], json.dumps(r, ensure_ascii=False), added_by, created, created))
                + ');\n')
print(len(rows), 'recipes ->', out)
