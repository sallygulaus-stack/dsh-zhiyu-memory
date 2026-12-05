PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS core_memories (
  id TEXT PRIMARY KEY NOT NULL,
  fact_key TEXT UNIQUE CHECK(fact_key IS NULL OR (fact_key GLOB '*.*' AND instr(fact_key, ' ') = 0)),
  subject TEXT NOT NULL CHECK(subject IN ('user','zhiyu','shared')),
  category TEXT NOT NULL CHECK(category IN ('identity','preference','relationship','boundary','habit','milestone')),
  content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 1498),
  source_type TEXT NOT NULL CHECK(source_type IN ('direct_tool','promoted','migrated')),
  evidence_quote TEXT NOT NULL DEFAULT '',
  evidence_speaker TEXT CHECK(evidence_speaker IN ('user','zhiyu')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_confirmed_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','demoted','deleted'))
) STRICT;
CREATE INDEX IF NOT EXISTS idx_core_active ON core_memories(status, last_confirmed_at);

CREATE TABLE IF NOT EXISTS observation_pool (
  id TEXT PRIMARY KEY NOT NULL,
  fact_key TEXT NOT NULL CHECK(fact_key GLOB '*.*' AND instr(fact_key, ' ') = 0),
  subject TEXT NOT NULL CHECK(subject IN ('user','zhiyu','shared')),
  action_type TEXT NOT NULL CHECK(action_type IN ('add','override')),
  target_core_id TEXT REFERENCES core_memories(id),
  candidate_content TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('identity','preference','relationship','boundary','habit','milestone')),
  evidence_days_json TEXT NOT NULL CHECK(json_valid(evidence_days_json)),
  evidence_items_json TEXT NOT NULL CHECK(json_valid(evidence_items_json)),
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','promoted','expired','rejected'))
) STRICT;
CREATE INDEX IF NOT EXISTS idx_observation_lookup ON observation_pool(fact_key, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_observation_expiry ON observation_pool(status, expires_at);

CREATE TABLE IF NOT EXISTS episodic_memories (
  id TEXT PRIMARY KEY NOT NULL,
  record_type TEXT NOT NULL CHECK(record_type IN ('state','episode')),
  fact_key TEXT CHECK(fact_key IS NULL OR (fact_key GLOB '*.*' AND instr(fact_key, ' ') = 0)),
  subject TEXT NOT NULL CHECK(subject IN ('user','zhiyu','shared')),
  content TEXT NOT NULL CHECK(length(content)>0),
  evidence_quote TEXT NOT NULL DEFAULT '',
  evidence_speaker TEXT CHECK(evidence_speaker IN ('user','zhiyu')),
  source_date TEXT,
  occurred_at INTEGER NOT NULL,
  last_supported_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_recalled_at INTEGER,
  recall_count INTEGER NOT NULL DEFAULT 0 CHECK(recall_count>=0),
  importance REAL NOT NULL CHECK(importance BETWEEN 0.1 AND 1.0),
  emotion_intensity REAL NOT NULL CHECK(emotion_intensity BETWEEN 0.0 AND 1.0),
  half_life_days REAL NOT NULL CHECK(half_life_days>0),
  status TEXT NOT NULL CHECK(status IN ('active','superseded','deleted','recall_blocked')),
  superseded_by TEXT REFERENCES episodic_memories(id) DEFERRABLE INITIALLY DEFERRED,
  embedding BLOB,
  embedding_dim INTEGER,
  embedding_model TEXT,
  legacy_json TEXT CHECK(legacy_json IS NULL OR json_valid(legacy_json)),
  CHECK((record_type='state' AND fact_key IS NOT NULL) OR (record_type='episode' AND fact_key IS NULL)),
  CHECK((embedding IS NULL AND embedding_dim IS NULL AND embedding_model IS NULL) OR
    (embedding IS NOT NULL AND embedding_dim>0 AND embedding_model IS NOT NULL AND length(embedding)=4*embedding_dim))
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_episodic_active_state ON episodic_memories(fact_key) WHERE record_type='state' AND status='active';
CREATE INDEX IF NOT EXISTS idx_episodic_status ON episodic_memories(status);

CREATE TABLE IF NOT EXISTS memory_tags (
  memory_id TEXT NOT NULL REFERENCES episodic_memories(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY(memory_id, tag)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_memory_tags_tag ON memory_tags(tag);

CREATE TABLE IF NOT EXISTS rejected_claims (
  id TEXT PRIMARY KEY NOT NULL,
  fact_key TEXT,
  normalized_claim TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  cooldown_until INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('claim','key') AND (scope='claim' OR fact_key IS NOT NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS idx_claim_cooldown ON rejected_claims(cooldown_until);

CREATE TABLE IF NOT EXISTS meta_state (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL CHECK(json_valid(value))
) STRICT;

PRAGMA user_version = 2;
