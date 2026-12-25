import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { migrate, openDb } from '../server/db.js';

test('upgrade through 003 restores old notes and preserves edits and lead references', (t) => {
  const db = openDb();
  t.after(() => db.close());
  migrate(db, new URL('.', import.meta.url));
  function apply(file) {
    db.exec(readFileSync(new URL('../server/migrations/' + file, import.meta.url), 'utf8'));
    db.prepare("INSERT INTO schema_migrations VALUES (?, datetime('now'))").run(file);
  }
  apply('001_init.sql');
  apply('002_notes.sql');
  db.exec(`INSERT INTO users VALUES (1,'Sam','s@test.example','admin','sales');
    INSERT INTO leads(name,email,message,submission_id) VALUES
      ('A','a@test.example','Hi','dup'), ('A','a@test.example','Hi','dup');
    INSERT INTO notes(lead_id,author_id,body) VALUES (2,1,'Call Monday'), (1,1,'Draft');`);
  apply('003_notes_content.sql');
  db.exec("UPDATE notes SET content = 'Edited' WHERE id = 2");
  migrate(db);
  assert.deepEqual(db.prepare('SELECT content FROM notes ORDER BY id').all().map(n => n.content),
    ['Call Monday', 'Edited']);
  assert.equal(db.prepare('SELECT lead_id FROM notes WHERE id = 1').get().lead_id, 2);
  const keys = db.prepare("SELECT submission_id FROM leads ORDER BY id").all();
  assert.deepEqual(keys.map(row => row.submission_id), ['dup', null]);
  assert.deepEqual(migrate(db), []);
});
