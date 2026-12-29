export interface Migration {
    version: number;
    name: string;
    sql: string;
}

/** Never change a released entry. Add a new one with the next number. */
export const MIGRATIONS: readonly Migration[] = [
    {
        version: 1,
        name: "platform",
        sql: `
CREATE TABLE robots (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    connection_profile_id TEXT NOT NULL,
    feature_id TEXT
) STRICT, WITHOUT ROWID;

CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    robot_id TEXT NOT NULL REFERENCES robots (id),
    schema_version INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('STARTING', 'RUNNING', 'STOPPING', 'STOPPED', 'FAILED')),
    started_at_unix_ns INTEGER NOT NULL,
    ended_at_unix_ns INTEGER,
    last_error TEXT,
    native_dropped INTEGER NOT NULL DEFAULT 0,
    native_rejected INTEGER NOT NULL DEFAULT 0,
    writer_dropped INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID;
CREATE INDEX sessions_by_start ON sessions (started_at_unix_ns, id);
CREATE INDEX sessions_by_robot ON sessions (robot_id, started_at_unix_ns, id);

CREATE TABLE session_keys (
    idempotency_key TEXT PRIMARY KEY,
    request TEXT NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions (id)
) STRICT, WITHOUT ROWID;

CREATE TABLE topic_registry (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id),
    name TEXT NOT NULL,
    message_type TEXT NOT NULL,
    qos_reliability TEXT NOT NULL,
    qos_durability TEXT NOT NULL,
    qos_depth INTEGER NOT NULL,
    unit TEXT,
    UNIQUE (session_id, name, message_type),
    UNIQUE (session_id, id)
) STRICT, WITHOUT ROWID;

-- The composite key rejects a topic that belongs to another session.
CREATE TABLE metric_samples (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL,
    topic_id TEXT NOT NULL,
    metric TEXT NOT NULL,
    unit TEXT,
    quality TEXT NOT NULL CHECK (quality IN ('VALID', 'NON_FINITE', 'MISSING')),
    value REAL,
    received_unix_ns INTEGER NOT NULL,
    source_sec INTEGER,
    source_nanosec INTEGER,
    source_clock TEXT NOT NULL,
    native_subscription_id INTEGER,
    native_sequence INTEGER,
    CHECK ((quality = 'VALID') = (value IS NOT NULL)),
    FOREIGN KEY (session_id, topic_id) REFERENCES topic_registry (session_id, id)
) STRICT;
CREATE INDEX metric_samples_by_time ON metric_samples (session_id, received_unix_ns);
CREATE INDEX metric_samples_by_metric
    ON metric_samples (session_id, topic_id, metric, received_unix_ns);

CREATE TABLE event_logs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id),
    topic_id TEXT,
    received_unix_ns INTEGER NOT NULL,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARNING', 'ERROR', 'CRITICAL')),
    source TEXT NOT NULL,
    details TEXT NOT NULL,
    UNIQUE (session_id, id),
    FOREIGN KEY (session_id, topic_id) REFERENCES topic_registry (session_id, id)
) STRICT;
CREATE INDEX event_logs_by_time ON event_logs (session_id, received_unix_ns, id);

CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    session_id TEXT REFERENCES sessions (id),
    kind TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
    created_at_unix_ns INTEGER NOT NULL,
    started_at_unix_ns INTEGER,
    ended_at_unix_ns INTEGER,
    pid INTEGER,
    progress REAL,
    exit_code INTEGER,
    last_error TEXT,
    input_ref TEXT
) STRICT, WITHOUT ROWID;

CREATE TABLE recordings (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions (id),
    job_id TEXT NOT NULL REFERENCES jobs (id),
    format TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('RECORDING', 'FINALIZING', 'READY', 'FAILED')),
    storage_key TEXT NOT NULL,
    created_at_unix_ns INTEGER NOT NULL,
    coverage_from_unix_ns INTEGER,
    coverage_to_unix_ns INTEGER,
    topic_ids TEXT NOT NULL,
    size_bytes INTEGER,
    completeness TEXT NOT NULL CHECK (completeness IN ('COMPLETE', 'PARTIAL', 'UNKNOWN')),
    evidence TEXT NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX recordings_by_session ON recordings (session_id, id);

CREATE TABLE abort_blackbox_bundles (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    event_id TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    trigger_received_unix_ns INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('CAPTURING', 'READY', 'PARTIAL', 'FAILED')),
    requested_from_unix_ns INTEGER NOT NULL,
    requested_to_unix_ns INTEGER NOT NULL,
    observed_from_unix_ns INTEGER,
    observed_to_unix_ns INTEGER,
    recording_ids TEXT NOT NULL,
    sources TEXT NOT NULL,
    parameter_snapshots TEXT NOT NULL,
    issues TEXT NOT NULL,
    snapshot_key TEXT,
    UNIQUE (event_id, rule_id),
    FOREIGN KEY (session_id, event_id) REFERENCES event_logs (session_id, id)
) STRICT;
CREATE INDEX abort_blackbox_bundles_by_session ON abort_blackbox_bundles (session_id, id);
`,
    },
    {
        version: 2,
        name: "studio",
        // Assets can be deleted while jobs and reports still name them, so nothing refers to them
        // with a foreign key.
        sql: `
ALTER TABLE jobs ADD COLUMN output_asset_id TEXT;

CREATE TABLE assets (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('urdf', 'step', 'gltf', 'slam_map_yaml', 'slam_map_image',
        'gazebo_sdf')),
    file_name TEXT NOT NULL,
    media_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    created_at_unix_ns INTEGER NOT NULL,
    source_asset_id TEXT
) STRICT, WITHOUT ROWID;

CREATE TABLE urdf_tf_reports (
    id TEXT PRIMARY KEY,
    urdf_asset_id TEXT NOT NULL,
    session_id TEXT REFERENCES sessions (id),
    status TEXT NOT NULL CHECK (status IN ('PASS', 'WARN', 'FAIL')),
    summary TEXT NOT NULL,
    checked_at_unix_ns INTEGER NOT NULL,
    issues TEXT NOT NULL
) STRICT;
`,
    },
];
