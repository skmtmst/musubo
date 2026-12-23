"""Exercise D1's trigger-depth ceiling at statement preparation and execution."""
import argparse
import csv
import re
import sqlite3
from pathlib import Path

BOOTSTRAP = Path(__file__).resolve().parents[1] / 'bootstrap.sql'
D1_LIMIT = 10
FOLDER_BUDGET = 8
FOLDER_TABLES = ('folders', 'friend_add_rule_folders', 'mileage_reward_folders', 'friend_add_rules', 'mileage_rewards')


def quote(name):
    return '"' + name.replace('"', '""') + '"'


def connect(bootstrap, foreign_keys, recursive_triggers):
    # EXPLAIN always prepares afresh, even if the limit changed since the last call.
    db = sqlite3.connect(':memory:', cached_statements=0)
    db.executescript(bootstrap.read_text())
    db.execute(f'PRAGMA foreign_keys={foreign_keys}')
    db.execute(f'PRAGMA recursive_triggers={recursive_triggers}')
    return db


def limit(db, depth):
    db.setlimit(sqlite3.SQLITE_LIMIT_TRIGGER_DEPTH, depth)
    assert db.getlimit(sqlite3.SQLITE_LIMIT_TRIGGER_DEPTH) == depth


def statements(db, table):
    name = quote(table)
    columns = [row[1] for row in db.execute(f'PRAGMA table_xinfo({name})') if row[6] == 0]
    yield 'INSERT', f'INSERT INTO {name} DEFAULT VALUES'
    yield 'DELETE', f'DELETE FROM {name} WHERE 0'
    assignments = [f'{quote(column)}={quote(column)}' for column in columns]
    for column, assignment in zip(columns, assignments):
        yield 'UPDATE ' + column, f'UPDATE {name} SET {assignment} WHERE 0'
    if assignments:
        yield 'UPDATE *', f'UPDATE {name} SET {", ".join(assignments)} WHERE 0'
        fields = ', '.join(map(quote, columns))
        values = ', '.join('NULL' for _ in columns)
        yield 'INSERT *', f'INSERT INTO {name} ({fields}) VALUES ({values})'
        updates = ', '.join(f'{quote(column)}=excluded.{quote(column)}' for column in columns)
        yield 'UPSERT *', f'INSERT INTO {name} ({fields}) VALUES ({values}) ON CONFLICT DO UPDATE SET {updates}'


def audit(bootstrap, destination):
    """Inspect every table without executing writes or triggering data constraints."""
    with destination.open('w', newline='') as output:
        writer = csv.writer(output, delimiter='\t')
        writer.writerow(['foreign_keys', 'recursive_triggers', 'table', 'operation', 'result'])
        for fk, recursive in [(0, 0), (1, 0), (1, 1)]:
            db = connect(bootstrap, fk, recursive)
            try:
                tables = db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").fetchall()
                limit(db, D1_LIMIT)
                for (table,) in tables:
                    for operation, sql in statements(db, table):
                        try:
                            db.execute('EXPLAIN ' + sql).fetchall()
                            result = 'OK'
                        except sqlite3.Error as error:
                            result = str(error)
                        writer.writerow([fk, recursive, table, operation, result])
            finally:
                db.close()
    print(f'{len(tables)} tables audited at depth {D1_LIMIT}')


def check_preparation(bootstrap):
    failures = []
    for fk, recursive in [(0, 0), (1, 0), (1, 1)]:
        db = connect(bootstrap, fk, recursive)
        try:
            limit(db, FOLDER_BUDGET)
            for table in FOLDER_TABLES:
                for operation, sql in statements(db, table):
                    try:
                        db.execute('EXPLAIN ' + sql).fetchall()
                    except sqlite3.Error as error:
                        failures.append(f'FK={fk}, recursive={recursive}: {table} {operation}: {error}')
            # Include the actual write shapes assembled by the folder helpers,
            # account rollback, and tenant-retention purge.
            actual_writes = [
                ('tag edit', "UPDATE folders SET name=?,color=?,updated_at=? WHERE id=? AND kind='tag'", 4),
                ('folder edit', "UPDATE folders SET color=?,name=?,parent_id=?,display_order=?,updated_at=?,revision=revision+1 WHERE id=?", 6),
                ('folder reorder', "UPDATE folders SET display_order=?,updated_at=?,revision=revision+1 WHERE id=?", 3),
                ('account rollback', "DELETE FROM line_accounts WHERE id=?", 1),
                ('tenant purge', "DELETE FROM line_accounts WHERE rowid IN (SELECT line_accounts.rowid FROM line_accounts WHERE line_accounts.tenant_id=? ORDER BY line_accounts.rowid LIMIT ?)", 2),
            ]
            for label, sql, parameters in actual_writes:
                try:
                    db.execute('EXPLAIN ' + sql, [None] * parameters).fetchall()
                except sqlite3.Error as error:
                    failures.append(f'FK={fk}, recursive={recursive}: {label}: {error}')
        finally:
            db.close()
    assert not failures, '\n' + '\n'.join(failures)


def row(db, statement, *values):
    return db.execute(statement, values).fetchone()


def check_operations(bootstrap, recursive):
    db = connect(bootstrap, 1, recursive)
    try:
        limit(db, D1_LIMIT)
        db.executescript("""
            INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token)
            VALUES('a','A','a','fixture','fixture'),('b','B','b','fixture','fixture');
        """)
        schema = row(db, "SELECT sql FROM sqlite_schema WHERE name='folders'")[0]
        kinds = re.findall(r"'([^']+)'", re.search(r'CHECK\s*\(kind IN\s*\((.*?)\)\)', schema, re.S).group(1))
        assert 'tag' in kinds and 'friend_add_rule' in kinds and 'mileage_reward' in kinds
        for kind in kinds:
            parent = kind + '-parent'
            child = kind + '-child'
            db.execute('INSERT INTO folders(id,kind,account_id,name) VALUES(?,?,?,?)', (parent, kind, 'a', parent))
            db.execute('INSERT INTO folders(id,kind,account_id,name,parent_id) VALUES(?,?,?,?,?)', (child, kind, 'a', child, parent))
            assert row(db, 'SELECT revision FROM folders WHERE id=?', parent) == (2,)
            db.execute("UPDATE folders SET name=?,updated_at='renamed',revision=revision+1 WHERE id=?", (child+'-renamed', child))
            db.execute("UPDATE folders SET color='#16a34a',updated_at='colored',revision=revision+1 WHERE id=?", (child,))
            db.execute("UPDATE folders SET display_order=9,updated_at='ordered',revision=revision+1 WHERE id=?", (child,))
            db.execute("UPDATE folders SET name=?,color='#3b82f6',updated_at='saved',revision=revision+1 WHERE id=?", (child+'-saved', child))
            assert row(db, 'SELECT name,color,display_order,revision,updated_at FROM folders WHERE id=?', child) == (child+'-saved','#3b82f6',9,5,'saved')
            if kind == 'friend_add_rule':
                assert row(db, 'SELECT name,color FROM friend_add_rule_folders WHERE id=?', child) == (child+'-saved','#3b82f6')
            if kind == 'mileage_reward':
                assert row(db, 'SELECT name,display_order FROM mileage_reward_folders WHERE id=?', child) == (child+'-saved',9)
            db.execute('DELETE FROM folders WHERE id=?', (child,))
            assert row(db, 'SELECT revision FROM folders WHERE id=?', parent) == (3,)
            db.execute('DELETE FROM folders WHERE id=?', (parent,))
            assert row(db, 'SELECT id FROM folders WHERE kind=?', kind) is None
            # Parent deletion also has to clean both old tables through FK cascades.
            db.execute('INSERT INTO folders(id,kind,account_id,name) VALUES(?,?,?,?)', (parent, kind, 'a', parent))
            db.execute('INSERT INTO folders(id,kind,account_id,name,parent_id) VALUES(?,?,?,?,?)', (child, kind, 'a', child, parent))
            db.execute('DELETE FROM folders WHERE id=?', (parent,))
            assert row(db, 'SELECT id FROM folders WHERE kind=?', kind) is None
        assert row(db, 'SELECT COUNT(*) FROM friend_add_rule_folders') == (0,)
        assert row(db, 'SELECT COUNT(*) FROM mileage_reward_folders') == (0,)

        db.executescript("""
            INSERT INTO friend_add_rule_folders(id,line_account_id,name,color,created_at,updated_at,create_idempotency_key,created_by_staff_id)
            VALUES('friend','a','Old','#16a34a','now','now','key-a','staff'),('other','b','Old',NULL,'now','now','key-b','staff');
            INSERT INTO friend_add_rules(id,line_account_id,friend_kind,name,folder_name,priority,status)
            VALUES('rule','a','first_time','rule','Old',1,'published'),('foreign','b','first_time','foreign','Old',1,'draft');
            INSERT INTO friend_add_rule_versions(id,rule_id,version_number,definition_snapshot,status)
            VALUES('version','rule',1,'{}','published');
            INSERT INTO mileage_reward_folders(id,line_account_id,name,display_order,created_at,updated_at)
            VALUES('reward','a','Old',2,'now','now');
            INSERT INTO mileage_programs(id,code,name,created_at,updated_at) VALUES('p','p','program','now','now');
            INSERT INTO mileage_rewards(id,line_account_id,program_id,name,reward_kind,folder_id)
            VALUES('reward-item','a','p','reward','tag','reward');
        """)
        def rule():
            return row(db, "SELECT folder_id,folder_name,lock_version FROM friend_add_rules WHERE id='rule'")
        assert rule() == ('friend','Old',1)
        revision = row(db, "SELECT revision FROM folders WHERE id='friend'")[0]
        db.execute("UPDATE friend_add_rule_folders SET name='New',color='#ef4444',updated_at='legacy' WHERE id='friend'")
        assert row(db, "SELECT name,color,revision,updated_at FROM folders WHERE id='friend'") == ('New','#ef4444',revision+1,'legacy')
        assert rule() == ('friend','New',2)
        db.execute("UPDATE folders SET name='Common',color=NULL,updated_at='common',revision=revision+1 WHERE id='friend'")
        assert row(db, "SELECT name,color,updated_at,create_idempotency_key,created_by_staff_id FROM friend_add_rule_folders WHERE id='friend'") == ('Common',None,'common','key-a','staff')
        assert rule() == ('friend','Common',3)
        db.execute("UPDATE folders SET color='#3b82f6',revision=revision+1 WHERE id='friend'")
        assert rule() == ('friend','Common',3)
        assert row(db, "SELECT folder_name,lock_version FROM friend_add_rules WHERE id='foreign'") == ('Old',1)
        # Legacy rule names continue to create folders and resolve IDs. A stale version must fail.
        assert db.execute("UPDATE friend_add_rules SET folder_name='Stale' WHERE id='rule' AND lock_version=2").rowcount == 0
        db.execute("UPDATE friend_add_rules SET folder_name='Another',lock_version=lock_version+1 WHERE id='rule' AND lock_version=3")
        new_id, new_name, version = rule()
        assert new_name == 'Another' and version == 4
        assert row(db, 'SELECT name FROM friend_add_rule_folders WHERE id=?', new_id) == ('Another',)
        db.execute("UPDATE friend_add_rules SET folder_id='friend' WHERE id='rule'")
        assert rule() == ('friend','Common',5)
        # An explicit ID takes precedence when both fields differ, as in the
        # two previous triggers. Creating the name-only folder is also retained.
        db.execute("UPDATE friend_add_rules SET folder_id=?,folder_name='Unused' WHERE id='rule'", (new_id,))
        assert rule() == (new_id,'Another',6)
        assert row(db, "SELECT name FROM folders WHERE kind='friend_add_rule' AND account_id='a' AND name='Unused'") == ('Unused',)
        db.execute("UPDATE friend_add_rules SET folder_id='friend',folder_name='Common' WHERE id='rule'")
        assert rule() == ('friend','Common',6)
        db.execute("DELETE FROM friend_add_rule_folders WHERE id='friend'")
        assert row(db, "SELECT id FROM folders WHERE id='friend'") is None
        assert rule() == (None,None,7)
        assert row(db, "SELECT status FROM friend_add_rule_versions WHERE id='version'") == ('published',)
        assert row(db, "SELECT name FROM friend_add_rule_folders WHERE id='other'") == ('Old',)
        db.execute("UPDATE mileage_reward_folders SET name='Legacy',display_order=8,updated_at='legacy' WHERE id='reward'")
        assert row(db, "SELECT name,display_order,updated_at,revision FROM folders WHERE id='reward'") == ('Legacy',8,'legacy',3)
        db.execute("UPDATE folders SET name='Common',display_order=3,updated_at='common',revision=revision+1 WHERE id='reward'")
        assert row(db, "SELECT name,display_order,updated_at FROM mileage_reward_folders WHERE id='reward'") == ('Common',3,'common')
        db.execute("DELETE FROM mileage_reward_folders WHERE id='reward'")
        assert row(db, "SELECT id FROM folders WHERE id='reward'") is None
        assert row(db, "SELECT folder_id FROM mileage_rewards WHERE id='reward-item'") == (None,)

        # Rollback of a partially created LINE account uses these four DELETEs.
        db.executescript("""
            INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token)
            VALUES('pending','Pending','pending','fixture','fixture');
            INSERT INTO folders(id,kind,account_id,name) VALUES
              ('pending-friend','friend_add_rule','pending','pending'),('pending-reward','mileage_reward','pending','pending');
            INSERT INTO account_settings(id,line_account_id,key,value) VALUES('pending-setting','pending','example','old');
            INSERT INTO account_settings(id,line_account_id,key,value) VALUES('pending-setting','pending','example','new')
            ON CONFLICT(line_account_id,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at;
        """)
        assert row(db, "SELECT value FROM account_settings WHERE id='pending-setting'") == ('new',)
        for table in ('account_settings', 'line_account_tag_links', 'line_account_connection_checks'):
            db.execute(f'DELETE FROM {table} WHERE line_account_id=?', ('pending',))
        db.execute('DELETE FROM line_accounts WHERE id=?', ('pending',))
        assert row(db, "SELECT id FROM line_accounts WHERE id='pending'") is None
        assert row(db, "SELECT id FROM folders WHERE account_id='pending'") is None
        assert row(db, "SELECT id FROM friend_add_rule_folders WHERE line_account_id='pending'") is None
        assert row(db, "SELECT id FROM mileage_reward_folders WHERE line_account_id='pending'") is None
        assert row(db, "SELECT COUNT(*) FROM line_accounts WHERE id IN ('a','b')") == (2,)
        assert db.execute('PRAGMA foreign_key_check').fetchall() == []
        print(f'{len(kinds)} folder kinds and legacy synchronization passed (recursive_triggers={recursive})')
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bootstrap', type=Path, default=BOOTSTRAP)
    parser.add_argument('--audit', type=Path)
    args = parser.parse_args()
    print(f'SQLite {sqlite3.sqlite_version}, trigger limit API available: {hasattr(sqlite3.Connection, "setlimit")}')
    if args.audit:
        audit(args.bootstrap, args.audit)
    else:
        check_preparation(args.bootstrap)
        for recursive in (0, 1):
            check_operations(args.bootstrap, recursive)
        print(f'Folder statements fit depth {FOLDER_BUDGET}; writes passed at depth {D1_LIMIT}')


if __name__ == '__main__':
    main()
