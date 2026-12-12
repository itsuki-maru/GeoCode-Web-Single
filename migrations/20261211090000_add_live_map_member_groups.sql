CREATE TABLE live_map_member_group (
    map_id TEXT NOT NULL REFERENCES live_map(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    name TEXT NOT NULL CHECK (length(name) <= 100 AND trim(name) <> ''),
    sort_order INTEGER NOT NULL,
    PRIMARY KEY (map_id, id)
);

-- カメラ視聴接続が参照するメンバーテーブルを再作成せず、既存の共有対象は未所属とする。
ALTER TABLE live_map_member ADD COLUMN group_id TEXT;

-- SQLiteでは列追加時に複合外部キーを定義できないため、地図内での所属を検査する。
CREATE TRIGGER check_live_map_member_group_insert
BEFORE INSERT ON live_map_member
WHEN NEW.group_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM live_map_member_group WHERE map_id = NEW.map_id AND id = NEW.group_id
)
BEGIN
    SELECT RAISE(ABORT, '同じ地図に存在するグループを指定してください');
END;

CREATE TRIGGER check_live_map_member_group_update
BEFORE UPDATE OF map_id, group_id ON live_map_member
WHEN NEW.group_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM live_map_member_group WHERE map_id = NEW.map_id AND id = NEW.group_id
)
BEGIN
    SELECT RAISE(ABORT, '同じ地図に存在するグループを指定してください');
END;

CREATE TRIGGER check_live_map_member_group_key_update
BEFORE UPDATE OF map_id, id ON live_map_member_group
WHEN (OLD.map_id <> NEW.map_id OR OLD.id <> NEW.id) AND EXISTS (
    SELECT 1 FROM live_map_member WHERE map_id = OLD.map_id AND group_id = OLD.id
)
BEGIN
    SELECT RAISE(ABORT, '所属メンバーがいるグループのキーは変更できません');
END;

CREATE TRIGGER unassign_deleted_live_map_group
AFTER DELETE ON live_map_member_group
BEGIN
    UPDATE live_map_member SET group_id = NULL WHERE map_id = OLD.map_id AND group_id = OLD.id;
END;
