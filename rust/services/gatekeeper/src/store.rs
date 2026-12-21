use crate::history_view::{history_entries, Transitions};
use std::{
    borrow::Cow, collections::HashMap, env, fs, net::IpAddr, path::PathBuf, sync::Mutex as StdMutex,
};

use anyhow::{Context, Result};
use mongodb::{
    bson::{self, doc, Bson, Document},
    options::IndexOptions,
    sync::Client as MongoClient,
    IndexModel,
};
use redis::Commands;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{config::Config, event_index::{EventIndex, EventQuery}, generate_json_cid};

// Each queued operation is its own document in "queue", { registry, op },
// because MongoDB limits a document to 16 MiB and a registry's queue can hold
// more than that. A queue is read in _id order. A queue stored the old way, as
// one { id, ops } document, is moved into entries at startup. An entry's _id is
// fixed by its registry and place, so a move that stopped part way is finished
// on the next start without queueing anything twice; string _ids sort before
// generated ones, so moved operations stay first.
fn move_legacy_mongo_queues(queue: &mongodb::sync::Collection<Document>) -> Result<()> {
    let legacy = queue
        .find(doc! { "ops": { "$exists": true } })
        .run()
        .context("failed to read mongodb legacy queues")?
        .collect::<std::result::Result<Vec<_>, _>>()
        .context("failed to read mongodb legacy queues")?;
    for row in legacy {
        let registry = row
            .get_str("id")
            .context("legacy queue without id")?
            .to_string();
        if let Ok(ops) = row.get_array("ops") {
            for (index, op) in ops.iter().enumerate() {
                queue
                    .replace_one(
                        doc! { "_id": format!("{registry}/{index:010}") },
                        doc! { "registry": &registry, "op": op.clone() },
                    )
                    .upsert(true)
                    .run()
                    .context("failed to move mongodb legacy queue")?;
            }
        }
        queue
            .delete_one(doc! { "id": &registry, "ops": { "$exists": true } })
            .run()
            .context("failed to remove mongodb legacy queue")?;
    }
    Ok(())
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct EventRecord {
    pub(crate) registry: String,
    pub(crate) time: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) ordinal: Option<Vec<u64>>,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub(crate) operation: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) opid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) did: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) registration: Option<Value>,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct JsonDbFile {
    pub(crate) dids: HashMap<String, Vec<EventRecord>>,
    #[serde(default)]
    pub(crate) candidates: HashMap<String, Vec<EventRecord>>,
    #[serde(default)]
    pub(crate) queue: HashMap<String, Vec<Value>>,
    #[serde(default)]
    pub(crate) blocks: HashMap<String, HashMap<String, Value>>,
    #[serde(default)]
    pub(crate) ops: HashMap<String, Value>,
}

pub(crate) struct JsonDb {
    pub(crate) backend: DbBackend,
    pub(crate) data: JsonDbFile,
    pub(crate) redis_connection: Option<StdMutex<redis::Connection>>,
    // Follows every accepted-history write below; see set_events.
    pub(crate) event_index: EventIndex,
}

#[derive(Clone)]
pub(crate) enum DbBackend {
    Memory,
    JsonFile {
        path: PathBuf,
    },
    Sqlite {
        path: PathBuf,
    },
    Redis {
        url: String,
        namespace: String,
    },
    Mongo {
        url: String,
        database: String,
    },
}

pub(crate) trait GatekeeperDb {
    fn add_create_event(&mut self, did: &str, event: EventRecord) -> Result<String>;
    fn add_followup_event(&mut self, did: &str, event: EventRecord) -> Result<bool>;
    fn get_events(&self, did: &str) -> Vec<EventRecord>;
    fn set_events(&mut self, did: &str, events: Vec<EventRecord>) -> Result<()>;
    fn delete_events(&mut self, did: &str) -> Result<()>;
    fn reset_db(&mut self) -> Result<()>;
    fn add_operation(&mut self, opid: &str, operation: Value) -> Result<()>;
    fn get_operation(&self, opid: &str) -> Option<Value>;
    // Retrieval aliases are retained in the operation cache, not trusted from relay metadata.
    fn canonical_reference(&self, reference: &str) -> String {
        self.get_operation(reference).and_then(|operation| generate_json_cid(&operation).ok())
            .unwrap_or_else(|| reference.to_string())
    }
    fn queue_operation(&mut self, registry: &str, operation: Value) -> Result<usize>;
    fn get_queue(&self, registry: &str) -> Vec<Value>;
    fn clear_queue(&mut self, registry: &str, operations: &[Value]) -> Result<bool>;
    fn add_block(&mut self, registry: &str, block: Value) -> Result<bool>;
    fn get_block(&self, registry: &str, block_id: Option<BlockLookup>) -> Option<Value>;
    fn list_dids(&self, prefix: &str, requested: Option<&[String]>) -> Vec<String>;
    fn resolve_doc(&self, config: &Config, did: &str, options: ResolveOptions) -> Result<Value>;
}

#[derive(Clone, Default)]
pub(crate) struct ResolveOptions {
    pub(crate) version_time: Option<String>,
    pub(crate) version_sequence: Option<usize>,
    /// Canonical CID (or retained retrieval alias) of one operation in the
    /// accepted history. Mutually exclusive with `version_time` and
    /// `version_sequence`.
    pub(crate) version_id: Option<String>,
    /// A chain position, as (registry, ordinal). Not a resolution mode a
    /// caller can ask for -- the resolution surface is time- and
    /// sequence-based and ordinals are registry-internal -- but what
    /// `controller_at` resolves a controller at. For events on that registry
    /// only those the chain committed strictly before the ordinal are
    /// applied, which orders within a block where `version_time` cannot and
    /// survives a later block carrying an earlier timestamp. Events on any
    /// other registry fall back to `version_time`, since ordinals do not
    /// compare across registries.
    pub(crate) version_ordinal: Option<(String, Vec<u64>)>,
    pub(crate) confirm: bool,
    pub(crate) verify: bool,
}

pub(crate) struct ResolvedDoc {
    pub(crate) did_document: Value,
    pub(crate) did_document_data: Value,
    pub(crate) did_document_registration: Value,
    pub(crate) created: String,
    pub(crate) updated: Option<String>,
    pub(crate) deleted: Option<String>,
    pub(crate) version_id: String,
    pub(crate) version_sequence: usize,
    pub(crate) confirmed: bool,
    pub(crate) canonical_id: Option<String>,
    pub(crate) deactivated: bool,
    pub(crate) timestamp: Option<Value>,
}

pub(crate) enum BlockLookup {
    Height(u64),
    Hash(String),
}

/// A timestamp as the resolved document reports it: UTC, second precision,
/// `Z`. The TypeScript port normalizes every metadata timestamp this way
/// (`generateStandardDatetime`); clients stamp operations with millisecond
/// precision, so echoing the input made every DID's `created`, `updated` and
/// `deleted` differ between the ports. The accepted input is RFC 3339 with an
/// optional fraction, either separator case, and `z` or an offset; an
/// unparseable string is returned as given rather than failing resolution.
pub(crate) fn standard_datetime(time: &str) -> String {
    let mut normalized: Vec<char> = time.chars().collect();
    if let Some(separator) = normalized.get_mut(10) {
        if *separator == ' ' || *separator == 't' {
            *separator = 'T';
        }
    }
    if let Some(last) = normalized.last_mut() {
        if *last == 'z' {
            *last = 'Z';
        }
    }
    let normalized: String = normalized.into_iter().collect();
    match chrono::DateTime::parse_from_rfc3339(&normalized) {
        Ok(parsed) => parsed
            .with_timezone(&chrono::Utc)
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        Err(_) => time.to_string(),
    }
}

/// Whether resolution stops before this event: by ordinal if the event is on
/// the cutoff's registry, by time otherwise.
/// DID Resolution makes versionId and versionTime mutually exclusive; a
/// sequence is a third selector for the same thing, so it is excluded too.
pub(crate) fn validate_version_options(options: &ResolveOptions) -> Result<()> {
    if let Some(version_id) = options.version_id.as_deref() {
        if version_id.is_empty()
            || options.version_time.is_some()
            || options.version_sequence.is_some()
        {
            return Err(crate::resolver::invalid_options(
                "versionId cannot be combined with versionTime or versionSequence",
            ));
        }
    }
    Ok(())
}

pub(crate) fn past_cutoff(options: &ResolveOptions, event: &EventRecord) -> bool {
    if let Some((registry, ordinal)) = options.version_ordinal.as_ref() {
        if event.registry == *registry {
            return event
                .ordinal
                .as_ref()
                .map(|position| compare_ordinals(Some(position), Some(ordinal)).is_ge())
                .unwrap_or(false);
        }
    }
    match options.version_time.as_ref() {
        Some(version_time) => {
            // Compare instants, including offsets and subsecond precision,
            // consistently with TypeScript's Date comparison.
            chrono::DateTime::parse_from_rfc3339(&event.time)
                .ok()
                .zip(chrono::DateTime::parse_from_rfc3339(version_time).ok())
                .is_some_and(|(time, cutoff)| time.timestamp_millis() > cutoff.timestamp_millis())
        }
        None => false,
    }
}

pub(crate) fn compare_ordinals(
    left: Option<&Vec<u64>>,
    right: Option<&Vec<u64>>,
) -> std::cmp::Ordering {
    match (left, right) {
        (Some(left), Some(right)) => {
            for (l, r) in left.iter().zip(right.iter()) {
                match l.cmp(r) {
                    std::cmp::Ordering::Equal => continue,
                    other => return other,
                }
            }
            left.len().cmp(&right.len())
        }
        _ => std::cmp::Ordering::Equal,
    }
}

pub(crate) fn value_to_event_record(value: &Value) -> EventRecord {
    EventRecord {
        registry: value
            .get("registry")
            .and_then(Value::as_str)
            .unwrap_or("local")
            .to_string(),
        time: value
            .get("time")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        ordinal: value.get("ordinal").and_then(|items| {
            items
                .as_array()
                .map(|values| values.iter().filter_map(crate::proofs::ordinal_component).collect::<Vec<_>>())
        }),
        operation: value.get("operation").cloned().unwrap_or(Value::Null),
        opid: value
            .get("opid")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        did: value
            .get("did")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        registration: value.get("registration").cloned().filter(|v| !v.is_null()),
    }
}

pub(crate) fn event_record_to_value(event: &EventRecord) -> Value {
    let mut val = json!({
        "registry": event.registry,
        "time": event.time,
        "operation": event.operation,
        "opid": event.opid
    });
    if let Some(did) = &event.did {
        val["did"] = json!(did);
    }
    if let Some(ordinal) = &event.ordinal {
        val["ordinal"] = json!(ordinal);
    }
    if let Some(reg) = &event.registration {
        val["registration"] = reg.clone();
    }
    val
}

pub(crate) fn redis_event_to_stored_value(event: &EventRecord) -> Value {
    let mut stored = serde_json::to_value(event).unwrap_or_else(|_| json!({}));
    if event.opid.is_some() {
        if let Some(object) = stored.as_object_mut() {
            object.remove("operation");
        }
    }
    stored
}

pub(crate) fn hydrate_redis_event(
    raw: &str,
    ops: &HashMap<String, Value>,
) -> Result<EventRecord> {
    let mut event =
        serde_json::from_str::<EventRecord>(raw).context("failed to decode redis did event")?;
    if event.operation.is_null() {
        if let Some(opid) = event.opid.as_ref() {
            if let Some(operation) = ops.get(opid) {
                event.operation = operation.clone();
            }
        }
    }
    Ok(event)
}

fn encode_json_db_with_indent(data: &JsonDbFile) -> Result<Vec<u8>> {
    let mut buf = Vec::new();
    let formatter = serde_json::ser::PrettyFormatter::with_indent(b"    ");
    let mut ser = serde_json::Serializer::with_formatter(&mut buf, formatter);
    serde::Serialize::serialize(data, &mut ser).context("failed to encode db")?;
    Ok(buf)
}

pub(crate) fn chrono_like_now() -> String {
    use std::time::SystemTime;
    let now = SystemTime::now();
    let datetime: chrono::DateTime<chrono::Utc> = now.into();
    datetime.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Keys examined per SCAN step: large enough to keep round trips few, small
/// enough that no step holds Redis for long.
const REDIS_SCAN_COUNT: usize = 10_000;

/// Collects the keys matching `pattern` with SCAN, stopping once `limit` are
/// found. KEYS would block Redis while it walks every key in the database,
/// block checkpoints included (#1407). SCAN may return a key more than once.
fn redis_scan_keys(
    conn: &mut redis::Connection,
    pattern: &str,
    limit: Option<usize>,
) -> Result<Vec<String>> {
    let mut found = Vec::new();
    let mut cursor = 0u64;
    loop {
        let (next, keys): (u64, Vec<String>) = redis::cmd("SCAN")
            .arg(cursor)
            .arg("MATCH")
            .arg(pattern)
            .arg("COUNT")
            .arg(REDIS_SCAN_COUNT)
            .query(conn)?;
        found.extend(keys);
        if limit.is_some_and(|limit| found.len() >= limit) || next == 0 {
            break;
        }
        cursor = next;
    }
    found.sort();
    found.dedup();
    Ok(found)
}

impl JsonDb {
    // Accepted-history writes go through these, so the event index cannot miss
    // one, whichever caller or backend makes it. Creates and follow-ups may
    // decline to write, so their DID's history is reread afterwards.
    fn add_create_event(&mut self, did: &str, event: EventRecord) -> Result<String> {
        let before = self.indexed_state(did);
        let result = self.add_create_event_unindexed(did, event)?;
        self.refresh_event_index(did);
        self.record_if_written(did, before, false);
        Ok(result)
    }

    fn add_followup_event(&mut self, did: &str, event: EventRecord) -> Result<bool> {
        let before = self.indexed_state(did);
        let result = self.add_followup_event_unindexed(did, event)?;
        self.refresh_event_index(did);
        self.record_if_written(did, before, result);
        Ok(result)
    }

    // A create or a follow-up appends one event or declines to write, as a
    // repeated create does. Only a write is a change, so the DID is recorded
    // when the write was reported or its history has grown, unless the backend
    // made the write through `set_events`, which has recorded it already.
    fn indexed_state(&self, did: &str) -> (usize, u64) {
        (self.event_index.len_of(did), self.event_index.changes.sequence())
    }

    fn record_if_written(&mut self, did: &str, before: (usize, u64), reported: bool) {
        let (length, sequence) = before;
        let written = reported || self.event_index.len_of(did) != length;
        if written && self.event_index.changes.sequence() == sequence {
            self.event_index.record(did);
        }
    }

    fn set_events(&mut self, did: &str, events: Vec<EventRecord>) -> Result<()> {
        if !self.event_index.is_built() {
            return self.set_events_unindexed(did, events);
        }
        let indexed = events.clone();
        self.set_events_unindexed(did, events)?;
        self.event_index.set(did, &indexed);
        Ok(())
    }

    /// Replaces the accepted event at `index`, keeping the events after it.
    pub(crate) fn replace_event(
        &mut self,
        did: &str,
        index: usize,
        event: EventRecord,
    ) -> Result<()> {
        self.rewrite_events(did, event, |events, event| {
            if let Some(slot) = events.get_mut(index) {
                *slot = event;
            }
        })
    }

    /// Keeps the accepted events before `index` and appends `event` after them.
    pub(crate) fn branch_events(
        &mut self,
        did: &str,
        index: usize,
        event: EventRecord,
    ) -> Result<()> {
        self.rewrite_events(did, event, |events, event| {
            events.truncate(index);
            events.push(event);
        })
    }

    // Writes a history changed by one event, as `set_events` would write it:
    // every event carries its opid and its operation. A history held in memory
    // is changed where it is stored, so the write costs what the change does
    // rather than a copy of the whole history; any other backend reads the
    // history, changes it and writes it back.
    fn rewrite_events(
        &mut self,
        did: &str,
        event: EventRecord,
        change: impl FnOnce(&mut Vec<EventRecord>, EventRecord),
    ) -> Result<()> {
        if matches!(
            self.backend,
            DbBackend::Redis { .. } | DbBackend::Sqlite { .. } | DbBackend::Mongo { .. }
        ) {
            let mut events = self.get_events(did);
            for current in &mut events {
                if current.opid.is_none() {
                    current.opid = generate_json_cid(&current.operation).ok();
                }
            }
            change(&mut events, event);
            return self.set_events(did, events);
        }
        let suffix = Self::did_suffix(did)?;
        if let Some(opid) = event.opid.as_ref() {
            self.data.ops.insert(opid.clone(), event.operation.clone());
        }
        let ops = &mut self.data.ops;
        let events = self.data.dids.entry(suffix.clone()).or_default();
        for current in events.iter_mut() {
            if current.operation.is_null() {
                if let Some(operation) = current.opid.as_ref().and_then(|opid| ops.get(opid)) {
                    current.operation = operation.clone();
                }
            }
            if current.opid.is_none() {
                current.opid = generate_json_cid(&current.operation).ok();
            }
            if let Some(opid) = current.opid.as_ref() {
                if !ops.contains_key(opid) {
                    ops.insert(opid.clone(), current.operation.clone());
                }
            }
        }
        change(events, event);
        // As `set_events` does, the index follows the history only once it is saved.
        self.save()?;
        if let Some(events) = self.data.dids.get(&suffix) {
            self.event_index.set(did, events);
        }
        Ok(())
    }

    fn delete_events(&mut self, did: &str) -> Result<()> {
        self.delete_events_unindexed(did)?;
        self.event_index.delete(did);
        Ok(())
    }

    fn reset_db(&mut self) -> Result<()> {
        self.reset_db_unindexed()?;
        self.event_index.clear();
        Ok(())
    }

    // Brings the index in step with a history, without saying it changed.
    fn refresh_event_index(&mut self, did: &str) {
        if self.event_index.is_built() {
            let events = self.get_events(did);
            self.event_index.refresh(did, &events);
        }
    }

    /// Builds the event index from every stored history if nothing has yet.
    pub(crate) fn ensure_event_index(&mut self, did_prefix: &str) -> Result<()> {
        if !self.event_index.is_built() {
            let dids = self.list_dids(did_prefix, None);
            let histories = self.get_histories(&dids)?;
            self.event_index.build(histories.iter());
        }
        Ok(())
    }

    /// A page of exportable heads, by storage key, after the key `after`.
    pub(crate) fn list_heads(&mut self, after: Option<&str>, limit: usize) -> crate::event_index::HeadPage {
        self.event_index.heads_after(after, limit)
    }

    /// The exportable head of the DID with this storage key.
    pub(crate) fn lookup_head(&self, key: &str) -> Option<String> {
        self.event_index.head_of_key(key)
    }

    /// The DIDs whose accepted histories have changed after a sequence, by
    /// storage key, oldest first.
    pub(crate) fn list_changes(&self, since: Option<u64>, limit: usize) -> crate::event_index::ChangePage {
        self.event_index.changes.since(since, limit)
    }

    /// One page of accepted events and the number matching the query. Each
    /// event carries its DID, from the record or else from its storage key.
    pub(crate) fn list_events(&mut self, did_prefix: &str, query: &EventQuery<'_>) -> (usize, Vec<EventRecord>) {
        let (total, page) = self.event_index.query(query);
        let mut histories: HashMap<String, Vec<EventRecord>> = HashMap::new();
        let events = page
            .into_iter()
            .filter_map(|entry| {
                let did = format!("{did_prefix}:{}", entry.key);
                let history = histories
                    .entry(entry.key)
                    .or_insert_with(|| self.get_events(&did));
                let mut event = history.get(entry.position)?.clone();
                event.did.get_or_insert(did);
                Some(event)
            })
            .collect();
        (total, events)
    }

    fn did_suffix(did: &str) -> Result<String> {
        did.split(':')
            .next_back()
            .map(ToString::to_string)
            .context("invalid did suffix")
    }

    fn redis_did_key(namespace: &str, did: &str) -> Result<String> {
        let suffix = did.split(':').next_back().context("invalid did suffix")?;
        Ok(format!("{namespace}/dids/{suffix}"))
    }

    fn redis_operation_key(namespace: &str, opid: &str) -> String {
        format!("{namespace}/ops/{opid}")
    }

    fn redis_queue_key(namespace: &str, registry: &str) -> String {
        format!("{namespace}/registry/{registry}/queue")
    }

    fn redis_block_key(namespace: &str, registry: &str, hash: &str) -> String {
        format!("{namespace}/registry/{registry}/blocks/{hash}")
    }

    fn redis_height_map_key(namespace: &str, registry: &str) -> String {
        format!("{namespace}/registry/{registry}/heightMap")
    }

    fn redis_max_height_key(namespace: &str, registry: &str) -> String {
        format!("{namespace}/registry/{registry}/maxHeight")
    }

    fn with_redis_connection<T>(
        &self,
        f: impl FnOnce(&mut redis::Connection, &str) -> Result<T>,
    ) -> Result<T> {
        let DbBackend::Redis { namespace, .. } = &self.backend else {
            anyhow::bail!("backend is not redis");
        };
        let mutex = self
            .redis_connection
            .as_ref()
            .context("redis connection not initialized")?;
        let mut conn = mutex.lock().map_err(|_| anyhow::anyhow!("redis connection poisoned"))?;
        f(&mut conn, namespace)
    }

    pub(crate) fn load(config: &Config) -> Result<Self> {
        let backend = DbBackend::from_config(config);
        let data = backend.load_state()?;
        let redis_connection = match &backend {
            DbBackend::Redis { url, .. } => {
                let client =
                    redis::Client::open(url.as_str()).context("failed to open redis client")?;
                let conn = client
                    .get_connection()
                    .context("failed to connect to redis")?;
                Some(StdMutex::new(conn))
            }
            _ => None,
        };
        Ok(Self {
            backend,
            data,
            redis_connection,
            event_index: Default::default(),
        })
    }

    // Startup reads a bounded batch at a time instead of issuing two round trips
    // per DID. Other backends retain their ordinary history-read semantics.
    pub(crate) fn get_histories(
        &self,
        dids: &[String],
    ) -> Result<HashMap<String, Vec<EventRecord>>> {
        if !matches!(self.backend, DbBackend::Redis { .. }) {
            return Ok(dids
                .iter()
                .map(|did| (did.clone(), self.get_events(did)))
                .collect());
        }
        self.with_redis_connection(|conn, namespace| {
            let mut histories = HashMap::new();
            for batch in dids.chunks(256) {
                let mut pipe = redis::pipe();
                for did in batch {
                    pipe.cmd("LRANGE")
                        .arg(Self::redis_did_key(namespace, did)?)
                        .arg(0)
                        .arg(-1);
                }
                let rows: Vec<Vec<String>> = pipe.query(conn)?;
                let mut parsed = Vec::new();
                let mut ids = std::collections::HashSet::new();
                for events in rows {
                    let events: Vec<EventRecord> = events
                        .iter()
                        .map(|raw| serde_json::from_str(raw))
                        .collect::<std::result::Result<_, _>>()?;
                    for event in &events {
                        if event.operation.is_null() {
                            if let Some(opid) = &event.opid {
                                ids.insert(opid.clone());
                            }
                        }
                    }
                    parsed.push(events);
                }
                let ids: Vec<_> = ids.into_iter().collect();
                let mut operations = HashMap::new();
                if !ids.is_empty() {
                    let keys: Vec<_> = ids
                        .iter()
                        .map(|id| Self::redis_operation_key(namespace, id))
                        .collect();
                    let values: Vec<Option<String>> = conn.get(keys)?;
                    for (id, raw) in ids.into_iter().zip(values) {
                        if let Some(raw) = raw {
                            operations.insert(id, serde_json::from_str::<Value>(&raw)?);
                        }
                    }
                }
                for (did, mut events) in batch.iter().zip(parsed) {
                    for event in &mut events {
                        if event.operation.is_null() {
                            if let Some(operation) =
                                event.opid.as_ref().and_then(|id| operations.get(id))
                            {
                                event.operation = operation.clone();
                            }
                        }
                    }
                    histories.insert(did.clone(), events);
                }
            }
            Ok(histories)
        })
    }

    /// The whole journal at once. The service reads it a batch at a time with
    /// `get_candidates_for`; this is for tests that inspect it.
    #[cfg(test)]
    pub(crate) fn get_candidates(&self) -> Result<HashMap<String, Vec<EventRecord>>> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let rows: HashMap<String, String> =
                    conn.hgetall(format!("{namespace}/candidates"))?;
                rows.into_iter()
                    .map(|(did, raw)| Ok((did, serde_json::from_str(&raw)?)))
                    .collect()
            });
        }
        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path)?;
            let mut statement = conn.prepare("SELECT id, events FROM candidates")?;
            let rows = statement.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            return rows
                .map(|row| {
                    let (did, raw) = row?;
                    Ok((did, serde_json::from_str(&raw)?))
                })
                .collect();
        }
        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client()?;
                let collection = client
                    .database(self.mongo_database_name()?)
                    .collection::<Document>("candidates");
                let mut result = HashMap::new();
                for row in collection.find(doc! {}).run()? {
                    let row = row?;
                    result.insert(
                        row.get_str("id")?.to_string(),
                        bson::from_bson(row.get("events").context("missing candidates")?.clone())?,
                    );
                }
                return Ok(result);
            });
        }
        Ok(self.data.candidates.clone())
    }

    /// The journal entries of these DIDs. A DID with no entry is left out, which
    /// is not the same as a DID whose entry is empty.
    pub(crate) fn get_candidates_for(
        &self,
        dids: &[String],
    ) -> Result<HashMap<String, Vec<EventRecord>>> {
        if dids.is_empty() {
            return Ok(HashMap::new());
        }
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                // HMGET by name: with one field the client would send HGET and
                // answer with a single value.
                let rows: Vec<Option<String>> = redis::cmd("HMGET")
                    .arg(format!("{namespace}/candidates"))
                    .arg(dids)
                    .query(conn)?;
                let mut result = HashMap::new();
                for (did, raw) in dids.iter().zip(rows) {
                    if let Some(raw) = raw {
                        result.insert(did.clone(), serde_json::from_str(&raw)?);
                    }
                }
                Ok(result)
            });
        }
        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path)?;
            let mut statement = conn.prepare("SELECT events FROM candidates WHERE id = ?1")?;
            let mut result = HashMap::new();
            for did in dids {
                let raw: Option<String> = statement
                    .query_row(params![did], |row| row.get(0))
                    .optional()?;
                if let Some(raw) = raw {
                    result.insert(did.clone(), serde_json::from_str(&raw)?);
                }
            }
            return Ok(result);
        }
        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client()?;
                let collection = client
                    .database(self.mongo_database_name()?)
                    .collection::<Document>("candidates");
                let mut result = HashMap::new();
                for row in collection.find(doc! { "id": { "$in": dids } }).run()? {
                    let row = row?;
                    result.insert(
                        row.get_str("id")?.to_string(),
                        bson::from_bson(row.get("events").context("missing candidates")?.clone())?,
                    );
                }
                return Ok(result);
            });
        }
        Ok(dids
            .iter()
            .filter_map(|did| Some((did.clone(), self.data.candidates.get(did)?.clone())))
            .collect())
    }

    /// Every DID that has a journal entry.
    pub(crate) fn candidate_dids(&self) -> Result<Vec<String>> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                Ok(conn.hkeys(format!("{namespace}/candidates"))?)
            });
        }
        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path)?;
            let mut statement = conn.prepare("SELECT id FROM candidates")?;
            let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
            return rows.map(|row| Ok(row?)).collect();
        }
        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client()?;
                let collection = client
                    .database(self.mongo_database_name()?)
                    .collection::<Document>("candidates");
                let mut result = Vec::new();
                for row in collection.find(doc! {}).projection(doc! { "id": 1 }).run()? {
                    result.push(row?.get_str("id")?.to_string());
                }
                return Ok(result);
            });
        }
        Ok(self.data.candidates.keys().cloned().collect())
    }

    pub(crate) fn remove_blocks(&mut self, registry: &str, from_height: u64) -> Result<()> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let mut cursor = 0u64;
                let mut pipe = redis::pipe();
                pipe.atomic();
                loop {
                    let (next, keys): (u64, Vec<String>) = redis::cmd("SCAN")
                        .arg(cursor)
                        .arg("MATCH")
                        .arg(Self::redis_block_key(namespace, registry, "*"))
                        .arg("COUNT")
                        .arg(100)
                        .query(conn)?;
                    for key in keys {
                        let body: Option<String> = conn.get(&key)?;
                        if let Some(body) = body {
                            let block: Value = serde_json::from_str(&body)?;
                            if block["height"].as_u64().is_some_and(|h| h >= from_height) {
                                pipe.cmd("DEL").arg(key).ignore();
                            }
                        }
                    }
                    cursor = next;
                    if cursor == 0 {
                        break;
                    }
                }
                let map_key = Self::redis_height_map_key(namespace, registry);
                let heights: HashMap<String, String> = conn.hgetall(&map_key)?;
                let mut max_height: Option<u64> = None;
                for height in heights.keys() {
                    let value: u64 = height.parse()?;
                    if value >= from_height {
                        pipe.cmd("HDEL").arg(&map_key).arg(height).ignore();
                    } else {
                        max_height = Some(max_height.map_or(value, |previous| previous.max(value)));
                    }
                }
                let max_key = Self::redis_max_height_key(namespace, registry);
                if let Some(height) = max_height {
                    pipe.cmd("SET").arg(max_key).arg(height).ignore();
                } else {
                    pipe.cmd("DEL").arg(max_key).ignore();
                }
                pipe.query::<()>(conn)?;
                Ok(())
            });
        }
        if let DbBackend::Sqlite { path } = &self.backend {
            DbBackend::open_sqlite(path)?.execute(
                "DELETE FROM blocks WHERE registry = ?1 AND height >= ?2",
                params![registry, from_height as i64],
            )?;
            return Ok(());
        }
        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                self.mongo_client()?
                    .database(self.mongo_database_name()?)
                    .collection::<Document>("blocks")
                    .delete_many(
                        doc! { "registry": registry, "height": { "$gte": from_height as i64 } },
                    )
                    .run()?;
                return Ok(());
            });
        }
        if let Some(blocks) = self.data.blocks.get_mut(registry) {
            blocks.retain(|_, block| {
                block["height"]
                    .as_u64()
                    .is_none_or(|height| height < from_height)
            });
        }
        self.save()
    }

    pub(crate) fn set_candidates(&mut self, did: &str, events: Vec<EventRecord>) -> Result<()> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let _: usize = conn.hset(
                    format!("{namespace}/candidates"),
                    did,
                    serde_json::to_string(&events)?,
                )?;
                Ok(())
            });
        }
        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path)?;
            conn.execute("INSERT INTO candidates(id, events) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET events = excluded.events",
                params![did, serde_json::to_string(&events)?])?;
            return Ok(());
        }
        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client()?;
                client
                    .database(self.mongo_database_name()?)
                    .collection::<Document>("candidates")
                    .update_one(
                        doc! { "id": did },
                        doc! { "$set": { "events": bson::to_bson(&events)? } },
                    )
                    .upsert(true)
                    .run()?;
                return Ok(());
            });
        }
        self.data.candidates.insert(did.to_string(), events);
        self.save()
    }

    fn save(&self) -> Result<()> {
        self.backend.save_state(&self.data)
    }

    // The sync driver calls its own runtime's block_on, including when iterating
    // cursors. Keep every Mongo branch inside block_in_place on the service's
    // multi-thread Tokio runtime, not just client construction.
    fn mongo_client(&self) -> Result<MongoClient> {
        let DbBackend::Mongo { url, .. } = &self.backend else {
            anyhow::bail!("backend is not mongodb");
        };
        MongoClient::with_uri_str(url).context("failed to connect to mongodb")
    }

    fn mongo_database_name(&self) -> Result<&str> {
        let DbBackend::Mongo { database, .. } = &self.backend else {
            anyhow::bail!("backend is not mongodb");
        };
        Ok(database.as_str())
    }

    fn event_to_mongo_bson(event: &EventRecord) -> Result<Bson> {
        let stored = redis_event_to_stored_value(event);
        bson::to_bson(&stored).context("failed to encode mongo event")
    }

    fn value_from_bson(bson: &Bson) -> Result<Value> {
        bson::from_bson::<Value>(bson.clone()).context("failed to decode bson value")
    }

    fn add_create_event_unindexed(&mut self, did: &str, event: EventRecord) -> Result<String> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            if !self.get_events(did).is_empty() {
                return Ok(did.to_string());
            }

            self.with_redis_connection(|conn, namespace| {
                if let Some(opid) = event.opid.as_ref() {
                    let op_key = Self::redis_operation_key(namespace, opid);
                    let body = serde_json::to_string(&event.operation)
                        .context("failed to encode redis operation")?;
                    let _: () = conn
                        .set(op_key, body)
                        .context("failed to persist redis operation")?;
                }
                let did_key = Self::redis_did_key(namespace, did)?;
                let stored = redis_event_to_stored_value(&event);
                let body = serde_json::to_string(&stored)
                    .context("failed to serialize redis did event")?;
                let _: usize = conn
                    .rpush(&did_key, body)
                    .context("failed to persist redis did event")?;
                Ok(())
            })?;
            return Ok(did.to_string());
        }

        if matches!(self.backend, DbBackend::Sqlite { .. } | DbBackend::Mongo { .. }) {
            if !self.get_events(did).is_empty() {
                return Ok(did.to_string());
            }

            let mut events = self.get_events(did);
            if let (Some(opid), operation) = (event.opid.clone(), event.operation.clone()) {
                self.add_operation(&opid, operation)?;
            }
            events.push(event);
            self.set_events(did, events)?;
            return Ok(did.to_string());
        }

        let suffix = Self::did_suffix(did)?;
        let was_empty = self
            .data
            .dids
            .get(&suffix)
            .map(|events| events.is_empty())
            .unwrap_or(true);
        if !was_empty {
            return Ok(did.to_string());
        }

        if let (Some(opid), operation) = (event.opid.clone(), event.operation.clone()) {
            self.data.ops.insert(opid, operation);
        }
        self.data
            .dids
            .entry(suffix)
            .or_default()
            .push(event.clone());

        self.save()?;
        Ok(did.to_string())
    }

    fn add_followup_event_unindexed(&mut self, did: &str, event: EventRecord) -> Result<bool> {
        let canonical_previd = event.operation.get("previd").and_then(Value::as_str)
            .map(|reference| self.canonical_reference(reference));
        if matches!(self.backend, DbBackend::Redis { .. }) {
            let latest = self.resolve_doc(
                &Config {
                    port: 0,
                    bind_address: IpAddr::from([0, 0, 0, 0]),
                    db: String::new(),
                    data_dir: PathBuf::new(),
                    ipfs_url: String::new(),
                    did_prefix: String::new(),
                    registries: vec![],
                    pin_registries: vec![],
                    json_limit: 0,
                    upload_limit: 0,
                    download_limit: 0,
                    gc_interval_minutes: 0,
                    status_interval_minutes: 0,
                    admin_api_key: String::new(),
                    fallback_url: String::new(),
                    confirm_fallback_url: String::new(),
                    fallback_timeout_ms: 0,
                    ipfs_timeout_ms: 120_000,
                    max_queue_size: 0,
                    git_commit: String::new(),
                    version: String::new(),
                },
                did,
                ResolveOptions::default(),
            )?;

            let current_events = self.get_events(did);
            if current_events.is_empty() {
                anyhow::bail!("DID not found");
            }

            let previd = event
                .operation
                .get("previd")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow::anyhow!("missing operation.previd"))?;
            let current_version_id = latest
                .get("didDocumentMetadata")
                .and_then(|value| value.get("versionId"))
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow::anyhow!("missing current versionId"))?;

            if previd != current_version_id && canonical_previd.as_deref() != Some(current_version_id) {
                anyhow::bail!("invalid previd");
            }

            self.with_redis_connection(|conn, namespace| {
                if let Some(opid) = event.opid.as_ref() {
                    let op_key = Self::redis_operation_key(namespace, opid);
                    let body = serde_json::to_string(&event.operation)
                        .context("failed to encode redis operation")?;
                    let _: () = conn
                        .set(op_key, body)
                        .context("failed to persist redis operation")?;
                }
                let did_key = Self::redis_did_key(namespace, did)?;
                let stored = redis_event_to_stored_value(&event);
                let body = serde_json::to_string(&stored)
                    .context("failed to serialize redis did event")?;
                let _: usize = conn
                    .rpush(&did_key, body)
                    .context("failed to persist redis did event")?;
                Ok(())
            })?;
            return Ok(true);
        }

        if matches!(self.backend, DbBackend::Sqlite { .. } | DbBackend::Mongo { .. }) {
            let latest = self.resolve_doc(
                &Config {
                    port: 0,
                    bind_address: IpAddr::from([0, 0, 0, 0]),
                    db: String::new(),
                    data_dir: PathBuf::new(),
                    ipfs_url: String::new(),
                    did_prefix: String::new(),
                    registries: vec![],
                    pin_registries: vec![],
                    json_limit: 0,
                    upload_limit: 0,
                    download_limit: 0,
                    gc_interval_minutes: 0,
                    status_interval_minutes: 0,
                    admin_api_key: String::new(),
                    fallback_url: String::new(),
                    confirm_fallback_url: String::new(),
                    fallback_timeout_ms: 0,
                    ipfs_timeout_ms: 120_000,
                    max_queue_size: 0,
                    git_commit: String::new(),
                    version: String::new(),
                },
                did,
                ResolveOptions::default(),
            )?;

            let mut events = self.get_events(did);
            if events.is_empty() {
                anyhow::bail!("DID not found");
            }

            let previd = event
                .operation
                .get("previd")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow::anyhow!("missing operation.previd"))?;
            let current_version_id = latest
                .get("didDocumentMetadata")
                .and_then(|value| value.get("versionId"))
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow::anyhow!("missing current versionId"))?;

            if previd != current_version_id && canonical_previd.as_deref() != Some(current_version_id) {
                anyhow::bail!("invalid previd");
            }

            if let (Some(opid), operation) = (event.opid.clone(), event.operation.clone()) {
                self.add_operation(&opid, operation)?;
            }
            events.push(event);
            self.set_events(did, events)?;
            return Ok(true);
        }

        let suffix = Self::did_suffix(did)?;

        let latest = self.resolve_doc(
            &Config {
                port: 0,
                bind_address: IpAddr::from([0, 0, 0, 0]),
                db: String::new(),
                data_dir: PathBuf::new(),
                ipfs_url: String::new(),
                did_prefix: String::new(),
                registries: vec![],
                pin_registries: vec![],
                json_limit: 0,
                upload_limit: 0,
                download_limit: 0,
                gc_interval_minutes: 0,
                status_interval_minutes: 0,
                admin_api_key: String::new(),
                fallback_url: String::new(),
                confirm_fallback_url: String::new(),
                fallback_timeout_ms: 0,
                ipfs_timeout_ms: 120_000,
                max_queue_size: 0,
                git_commit: String::new(),
                version: String::new(),
            },
            did,
            ResolveOptions::default(),
        )?;

        let events = self.data.dids.get_mut(&suffix).context("DID not found")?;
        if events.is_empty() {
            anyhow::bail!("DID not found");
        }

        let previd = event
            .operation
            .get("previd")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow::anyhow!("missing operation.previd"))?;
        let current_version_id = latest
            .get("didDocumentMetadata")
            .and_then(|value| value.get("versionId"))
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow::anyhow!("missing current versionId"))?;

        if previd != current_version_id && canonical_previd.as_deref() != Some(current_version_id) {
            anyhow::bail!("invalid previd");
        }

        if let (Some(opid), operation) = (event.opid.clone(), event.operation.clone()) {
            self.data.ops.insert(opid, operation);
        }
        events.push(event.clone());

        self.save()?;
        Ok(true)
    }

    fn get_events(&self, did: &str) -> Vec<EventRecord> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self
                .with_redis_connection(|conn, namespace| {
                    let key = Self::redis_did_key(namespace, did)?;
                    let raw_events: Vec<String> = conn
                        .lrange(&key, 0, -1)
                        .context("failed to load redis did events")?;
                    let parsed = raw_events
                        .iter()
                        .map(|raw| {
                            serde_json::from_str::<EventRecord>(raw)
                                .context("failed to decode redis did event")
                        })
                        .collect::<Result<Vec<_>>>()?;

                    let missing_opids = parsed
                        .iter()
                        .filter(|event| event.operation.is_null())
                        .filter_map(|event| event.opid.clone())
                        .collect::<Vec<_>>();

                    let mut events = Vec::with_capacity(raw_events.len());
                    let mut ops = HashMap::new();
                    if !missing_opids.is_empty() {
                        let op_keys = missing_opids
                            .iter()
                            .map(|opid| Self::redis_operation_key(namespace, opid))
                            .collect::<Vec<_>>();
                        let raw_operations: Vec<Option<String>> = conn
                            .get(op_keys)
                            .context("failed to batch load redis operations")?;
                        for (opid, raw_operation) in missing_opids.iter().zip(raw_operations) {
                            if let Some(raw_operation) = raw_operation {
                                let operation = serde_json::from_str::<Value>(&raw_operation)
                                    .context("failed to decode redis operation")?;
                                ops.insert(opid.clone(), operation);
                            }
                        }
                    }

                    for (raw, parsed) in raw_events.into_iter().zip(parsed.into_iter()) {
                        if let Some(opid) = parsed.opid.as_ref() {
                            if !parsed.operation.is_null() {
                                ops.insert(opid.clone(), parsed.operation.clone());
                            }
                        }
                        let event = hydrate_redis_event(&raw, &ops)?;
                        events.push(event);
                    }
                    Ok(events)
                })
                .unwrap_or_default();
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let id = match Self::did_suffix(did) {
                Ok(id) => id,
                Err(_) => return Vec::new(),
            };
            let conn = match DbBackend::open_sqlite(path) {
                Ok(conn) => conn,
                Err(_) => return Vec::new(),
            };
            let raw = match conn.query_row(
                "SELECT events FROM dids WHERE id = ?1",
                [id.as_str()],
                |row| row.get::<_, String>(0),
            ).optional() {
                Ok(raw) => raw,
                Err(_) => return Vec::new(),
            };
            let Some(raw) = raw else {
                return Vec::new();
            };
            let stored = match serde_json::from_str::<Vec<EventRecord>>(&raw) {
                Ok(stored) => stored,
                Err(_) => return Vec::new(),
            };
            return stored
                .into_iter()
                .map(|mut event| {
                    if event.operation.is_null() {
                        if let Some(opid) = event.opid.as_ref() {
                            if let Some(operation) = self.get_operation(opid) {
                                event.operation = operation;
                            }
                        }
                    }
                    event
                })
                .collect();
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let id = match Self::did_suffix(did) {
                    Ok(id) => id,
                    Err(_) => return Vec::new(),
                };
                let client = match self.mongo_client() {
                    Ok(client) => client,
                    Err(_) => return Vec::new(),
                };
                let database = match self.mongo_database_name() {
                    Ok(database) => database,
                    Err(_) => return Vec::new(),
                };
                let coll = client.database(database).collection::<Document>("dids");
                let row = match coll.find_one(doc! { "id": &id }).run() {
                    Ok(row) => row,
                    Err(_) => return Vec::new(),
                };
                let Some(row) = row else {
                    return Vec::new();
                };
                let events = match row.get_array("events") {
                    Ok(events) => events.clone(),
                    Err(_) => return Vec::new(),
                };
                return events
                    .into_iter()
                    .filter_map(|item| {
                        let mut event = bson::from_bson::<EventRecord>(item).ok()?;
                        if event.operation.is_null() {
                            if let Some(opid) = event.opid.as_ref() {
                                if let Some(operation) = self.get_operation(opid) {
                                    event.operation = operation;
                                }
                            }
                        }
                        Some(event)
                    })
                    .collect();
            });
        }

        let suffix = match did.split(':').next_back() {
            Some(value) => value,
            None => return Vec::new(),
        };
        self.data
            .dids
            .get(suffix)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|mut event| {
                if event.operation.is_null() {
                    if let Some(opid) = event.opid.as_ref() {
                        if let Some(operation) = self.data.ops.get(opid) {
                            event.operation = operation.clone();
                        }
                    }
                }
                event
            })
            .collect()
    }

    fn set_events_unindexed(&mut self, did: &str, events: Vec<EventRecord>) -> Result<()> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let did_key = Self::redis_did_key(namespace, did)?;
                let mut pipe = redis::pipe();
                pipe.atomic().del(&did_key);
                let mut payloads = Vec::with_capacity(events.len());
                for event in &events {
                    if let Some(opid) = event.opid.as_ref() {
                        let op_key = Self::redis_operation_key(namespace, opid);
                        let body = serde_json::to_string(&event.operation)
                            .context("failed to encode redis operation")?;
                        pipe.cmd("SET").arg(op_key).arg(body);
                    }
                    let stored = redis_event_to_stored_value(event);
                    payloads.push(
                        serde_json::to_string(&stored)
                            .context("failed to serialize redis did event")?,
                    );
                }
                if !payloads.is_empty() {
                    pipe.cmd("RPUSH").arg(&did_key).arg(payloads);
                }
                let _: () = pipe
                    .query(conn)
                    .context("failed to persist redis did events")?;
                Ok(())
            });
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let id = Self::did_suffix(did)?;
            let conn = DbBackend::open_sqlite(path)?;
            let mut stripped_events = Vec::with_capacity(events.len());
            for event in &events {
                if let Some(opid) = event.opid.as_ref() {
                    self.add_operation(opid, event.operation.clone())?;
                }
                let stored = redis_event_to_stored_value(event);
                stripped_events.push(
                    serde_json::from_value::<EventRecord>(stored)
                        .context("failed to encode sqlite did event")?,
                );
            }
            conn.execute(
                "INSERT INTO dids(id, events) VALUES (?1, ?2)
                 ON CONFLICT(id) DO UPDATE SET events = excluded.events",
                params![id, serde_json::to_string(&stripped_events)?],
            )
            .context("failed to persist sqlite did events")?;
            return Ok(());
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let id = Self::did_suffix(did)?;
                let client = self.mongo_client()?;
                let database = self.mongo_database_name()?.to_string();
                let coll = client.database(&database).collection::<Document>("dids");
                let mut encoded = Vec::with_capacity(events.len());
                for event in &events {
                    if let Some(opid) = event.opid.as_ref() {
                        self.add_operation(opid, event.operation.clone())?;
                    }
                    encoded.push(Self::event_to_mongo_bson(event)?);
                }
                coll.update_one(
                    doc! { "id": &id },
                    doc! { "$set": { "id": &id, "events": encoded } },
                )
                .upsert(true)
                .run()
                .context("failed to persist mongodb did events")?;
                return Ok(());
            });
        }

        let suffix = Self::did_suffix(did)?;
        for event in &events {
            if let Some(opid) = event.opid.as_ref() {
                self.data.ops.insert(opid.clone(), event.operation.clone());
            }
        }
        self.data.dids.insert(suffix, events.clone());

        self.save()
    }

    fn delete_events_unindexed(&mut self, did: &str) -> Result<()> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let did_key = Self::redis_did_key(namespace, did)?;
                let _: usize = conn
                    .del(&did_key)
                    .context("failed to delete redis did events")?;
                Ok(())
            });
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let id = Self::did_suffix(did)?;
            let conn = DbBackend::open_sqlite(path)?;
            conn.execute("DELETE FROM dids WHERE id = ?1", [id])
                .context("failed to delete sqlite did events")?;
            return Ok(());
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let id = Self::did_suffix(did)?;
                let client = self.mongo_client()?;
                let database = self.mongo_database_name()?.to_string();
                client
                    .database(&database)
                    .collection::<Document>("dids")
                    .delete_one(doc! { "id": &id })
                    .run()
                    .context("failed to delete mongodb did events")?;
                return Ok(());
            });
        }

        let suffix = Self::did_suffix(did)?;
        self.data.dids.remove(&suffix);
        self.save()
    }

    fn reset_db_unindexed(&mut self) -> Result<()> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let mut cursor = 0_u64;
                loop {
                    let (next_cursor, keys): (u64, Vec<String>) = redis::cmd("SCAN")
                        .arg(cursor)
                        .arg("MATCH")
                        .arg(format!("{namespace}/*"))
                        .arg("COUNT")
                        .arg(1000)
                        .query(conn)
                        .context("failed to scan redis namespace for reset")?;
                    if !keys.is_empty() {
                        let _: usize = conn
                            .del(keys)
                            .context("failed to delete redis namespace keys")?;
                    }
                    if next_cursor == 0 {
                        break;
                    }
                    cursor = next_cursor;
                }
                Ok(())
            });
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path)?;
            conn.execute("DELETE FROM candidates", [])?;
            conn.execute("DELETE FROM dids", [])
                .context("failed to clear sqlite dids")?;
            conn.execute("DELETE FROM queue", [])
                .context("failed to clear sqlite queue")?;
            conn.execute("DELETE FROM blocks", [])
                .context("failed to clear sqlite blocks")?;
            conn.execute("DELETE FROM operations", [])
                .context("failed to clear sqlite operations")?;
            return Ok(());
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client()?;
                let database = self.mongo_database_name()?.to_string();
                let db = client.database(&database);
                db.collection::<Document>("candidates")
                    .delete_many(doc! {})
                    .run()?;
                db.collection::<Document>("dids")
                    .delete_many(doc! {})
                    .run()
                    .context("failed to clear mongodb dids")?;
                db.collection::<Document>("queue")
                    .delete_many(doc! {})
                    .run()
                    .context("failed to clear mongodb queue")?;
                db.collection::<Document>("operations")
                    .delete_many(doc! {})
                    .run()
                    .context("failed to clear mongodb operations")?;
                return Ok(());
            });
        }

        self.data = JsonDbFile::default();
        self.save()
    }

    fn add_operation(&mut self, opid: &str, operation: Value) -> Result<()> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let key = Self::redis_operation_key(namespace, opid);
                let body = serde_json::to_string(&operation)
                    .context("failed to encode redis operation")?;
                let _: () = conn
                    .set(key, body)
                    .context("failed to persist redis operation")?;
                Ok(())
            });
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path)?;
            conn.execute(
                "INSERT INTO operations(opid, operation) VALUES (?1, ?2)
                 ON CONFLICT(opid) DO UPDATE SET operation = excluded.operation",
                params![opid, serde_json::to_string(&operation)?],
            )
            .context("failed to persist sqlite operation")?;
            return Ok(());
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client()?;
                let database = self.mongo_database_name()?.to_string();
                let coll = client.database(&database).collection::<Document>("operations");
                let mut op_doc = bson::to_document(&operation).context("failed to encode mongodb operation")?;
                op_doc.insert("opid", opid);
                coll.update_one(doc! { "opid": opid }, doc! { "$set": op_doc })
                    .upsert(true)
                    .run()
                    .context("failed to persist mongodb operation")?;
                return Ok(());
            });
        }

        self.data.ops.insert(opid.to_string(), operation.clone());
        self.save()
    }

    fn get_operation(&self, opid: &str) -> Option<Value> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self
                .with_redis_connection(|conn, namespace| {
                    let key = Self::redis_operation_key(namespace, opid);
                    let raw: Option<String> = conn
                        .get(&key)
                        .context("failed to load redis operation")?;
                    raw.map(|raw| {
                        serde_json::from_str::<Value>(&raw)
                            .context("failed to decode redis operation")
                    })
                    .transpose()
                })
                .ok()
                .flatten();
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path).ok()?;
            let raw = conn
                .query_row(
                    "SELECT operation FROM operations WHERE opid = ?1",
                    [opid],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .ok()??;
            return serde_json::from_str(&raw).ok();
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client().ok()?;
                let database = self.mongo_database_name().ok()?.to_string();
                let doc = client
                    .database(&database)
                    .collection::<Document>("operations")
                    .find_one(doc! { "opid": opid })
                    .projection(doc! { "_id": 0, "opid": 0 })
                    .run()
                    .ok()??;
                return bson::from_document::<Value>(doc).ok();
            });
        }

        self.data.ops.get(opid).cloned()
    }

    fn queue_operation(&mut self, registry: &str, operation: Value) -> Result<usize> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let key = Self::redis_queue_key(namespace, registry);
                let body = serde_json::to_string(&operation)
                    .context("failed to encode redis queue item")?;
                let len: usize = conn
                    .rpush(&key, body)
                    .context("failed to persist redis queue item")?;
                Ok(len)
            });
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path)?;
            let raw = conn
                .query_row("SELECT ops FROM queue WHERE id = ?1", [registry], |row| {
                    row.get::<_, String>(0)
                })
                .optional()
                .context("failed to load sqlite queue")?;
            let mut ops = raw
                .and_then(|raw| serde_json::from_str::<Vec<Value>>(&raw).ok())
                .unwrap_or_default();
            ops.push(operation);
            conn.execute(
                "INSERT INTO queue(id, ops) VALUES (?1, ?2)
                 ON CONFLICT(id) DO UPDATE SET ops = excluded.ops",
                params![registry, serde_json::to_string(&ops)?],
            )
            .context("failed to persist sqlite queue")?;
            return Ok(ops.len());
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client()?;
                let database = self.mongo_database_name()?.to_string();
                let coll = client.database(&database).collection::<Document>("queue");
                coll.insert_one(doc! {
                    "registry": registry,
                    "op": bson::to_bson(&operation).context("failed to encode mongodb queue item")?,
                })
                .run()
                .context("failed to persist mongodb queue")?;
                let len = coll
                    .count_documents(doc! { "registry": registry })
                    .run()
                    .context("failed to count mongodb queue")?;
                return Ok(len as usize);
            });
        }

        let len = {
            let queue = self.data.queue.entry(registry.to_string()).or_default();
            queue.push(operation.clone());
            queue.len()
        };
        self.save()?;
        Ok(len)
    }

    fn get_queue(&self, registry: &str) -> Vec<Value> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self
                .with_redis_connection(|conn, namespace| {
                    let key = Self::redis_queue_key(namespace, registry);
                    let raw_ops: Vec<String> = conn
                        .lrange(&key, 0, -1)
                        .context("failed to load redis queue")?;
                    raw_ops
                        .into_iter()
                        .map(|raw| {
                            serde_json::from_str::<Value>(&raw)
                                .context("failed to decode redis queue item")
                        })
                        .collect::<Result<Vec<_>>>()
                })
                .unwrap_or_default();
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = match DbBackend::open_sqlite(path) {
                Ok(conn) => conn,
                Err(_) => return Vec::new(),
            };
            let raw = match conn
                .query_row("SELECT ops FROM queue WHERE id = ?1", [registry], |row| {
                    row.get::<_, String>(0)
                })
                .optional()
            {
                Ok(raw) => raw,
                Err(_) => return Vec::new(),
            };
            return raw
                .and_then(|raw| serde_json::from_str::<Vec<Value>>(&raw).ok())
                .unwrap_or_default();
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = match self.mongo_client() {
                    Ok(client) => client,
                    Err(_) => return Vec::new(),
                };
                let database = match self.mongo_database_name() {
                    Ok(database) => database.to_string(),
                    Err(_) => return Vec::new(),
                };
                let entries = match client
                    .database(&database)
                    .collection::<Document>("queue")
                    .find(doc! { "registry": registry })
                    .sort(doc! { "_id": 1 })
                    .run()
                {
                    Ok(entries) => entries,
                    Err(_) => return Vec::new(),
                };
                return entries
                    .filter_map(|entry| entry.ok())
                    .filter_map(|entry| {
                        entry
                            .get("op")
                            .and_then(|op| Self::value_from_bson(op).ok())
                    })
                    .collect::<Vec<_>>();
            });
        }

        self.data.queue.get(registry).cloned().unwrap_or_default()
    }

    fn clear_queue(&mut self, registry: &str, operations: &[Value]) -> Result<bool> {
        let proof_values = operations
            .iter()
            .filter_map(|value| {
                value
                    .get("proof")
                    .and_then(|proof| proof.get("proofValue"))
                    .and_then(Value::as_str)
            })
            .collect::<Vec<_>>();

        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let key = Self::redis_queue_key(namespace, registry);
                let script = r#"
                    local key = KEYS[1]
                    local n = tonumber(ARGV[1])
                    local want = {}
                    for i = 1, n do
                      want[ARGV[i + 1]] = true
                    end
                    local function wanted(raw)
                      local ok, obj = pcall(cjson.decode, raw)
                      return ok and obj and obj.proof and obj.proof.proofValue and want[obj.proof.proofValue]
                    end
                    -- A mediator clears what it took from the head of the queue, in
                    -- order. When the first n entries are exactly the ones asked for,
                    -- trim them without reading the rest. Anything else, a repeated
                    -- entry included, is filtered below.
                    local head = redis.call('LRANGE', key, 0, n - 1)
                    local leading = 0
                    for i = 1, #head do
                      local ok, obj = pcall(cjson.decode, head[i])
                      if ok and obj and obj.proof and obj.proof.proofValue == ARGV[i + 1] then
                        leading = leading + 1
                      else
                        break
                      end
                    end
                    if leading == n then
                      redis.call('LTRIM', key, n, -1)
                      return n
                    end
                    local list = redis.call('LRANGE', key, 0, -1)
                    if #list == 0 then return 0 end
                    local keep = {}
                    for i = 1, #list do
                      if not wanted(list[i]) then keep[#keep + 1] = list[i] end
                    end
                    -- One call cannot carry more than a few thousand arguments,
                    -- and a script that fails after DEL has lost the queue.
                    redis.call('DEL', key)
                    for i = 1, #keep, 5000 do
                      redis.call('RPUSH', key, unpack(keep, i, math.min(i + 4999, #keep)))
                    end
                    return #list - #keep
                "#;
                let _: i64 = redis::cmd("EVAL")
                    .arg(script)
                    .arg(1)
                    .arg(&key)
                    .arg(proof_values.len())
                    .arg(&proof_values)
                    .query(conn)
                    .context("failed to clear redis queue entries")?;
                Ok(true)
            });
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path)?;
            let mut queue = self.get_queue(registry);
            queue.retain(|item| {
                let proof_value = item
                    .get("proof")
                    .and_then(|proof| proof.get("proofValue"))
                    .and_then(Value::as_str);
                !proof_values.iter().any(|value| Some(*value) == proof_value)
            });
            conn.execute(
                "INSERT INTO queue(id, ops) VALUES (?1, ?2)
                 ON CONFLICT(id) DO UPDATE SET ops = excluded.ops",
                params![registry, serde_json::to_string(&queue)?],
            )
            .context("failed to persist sqlite cleared queue")?;
            return Ok(true);
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client()?;
                let database = self.mongo_database_name()?.to_string();
                client
                    .database(&database)
                    .collection::<Document>("queue")
                    .delete_many(doc! {
                        "registry": registry,
                        "op.proof.proofValue": { "$in": bson::to_bson(&proof_values)? },
                    })
                    .run()
                    .context("failed to clear mongodb queue entries")?;
                return Ok(true);
            });
        }

        if let Some(queue) = self.data.queue.get_mut(registry) {
            queue.retain(|item| {
                let proof_value = item
                    .get("proof")
                    .and_then(|proof| proof.get("proofValue"))
                    .and_then(Value::as_str);
                !proof_values.iter().any(|value| Some(*value) == proof_value)
            });
        }

        self.save()?;
        Ok(true)
    }

    fn add_block(&mut self, registry: &str, block: Value) -> Result<bool> {
        let hash = block
            .get("hash")
            .and_then(Value::as_str)
            .context("missing block.hash")?
            .to_string();

        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self.with_redis_connection(|conn, namespace| {
                let block_key = Self::redis_block_key(namespace, registry, &hash);
                let body = serde_json::to_string(&block).context("failed to encode redis block")?;
                if let Some(height) = block.get("height").and_then(Value::as_u64) {
                    let height_map_key = Self::redis_height_map_key(namespace, registry);
                    let max_height_key = Self::redis_max_height_key(namespace, registry);
                    let current_max: Option<String> = conn
                        .get(&max_height_key)
                        .context("failed to load redis max height")?;
                    let current_max = current_max
                        .as_deref()
                        .and_then(|value| value.parse::<u64>().ok())
                        .unwrap_or(0);
                    let next_max = current_max.max(height);
                    let mut pipe = redis::pipe();
                    pipe.atomic()
                        .cmd("SET")
                        .arg(&block_key)
                        .arg(body)
                        .cmd("HSET")
                        .arg(&height_map_key)
                        .arg(height.to_string())
                        .arg(&hash)
                        .cmd("SET")
                        .arg(&max_height_key)
                        .arg(next_max.to_string());
                    let _: () = pipe
                        .query(conn)
                        .context("failed to persist redis block transaction")?;
                } else {
                    let _: () = conn
                        .set(&block_key, body)
                        .context("failed to persist redis block")?;
                }
                Ok(true)
            });
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path)?;
            // Store the block time as an integer so it reads back as a JSON number,
            // matching the redis and mongo backends. It was previously stringified,
            // which left `timeISO` null on this backend (see get_block below).
            let time_value: i64 = match block.get("time") {
                Some(Value::Number(value)) => value
                    .as_i64()
                    .or_else(|| value.as_f64().map(|seconds| seconds as i64))
                    .unwrap_or(0),
                Some(Value::String(value)) => value.parse::<i64>().unwrap_or(0),
                _ => 0,
            };
            let txns = block
                .get("txns")
                .and_then(Value::as_i64)
                .or_else(|| block.get("txns").and_then(Value::as_u64).map(|value| value as i64))
                .unwrap_or(0);
            conn.execute(
                "INSERT OR REPLACE INTO blocks (registry, hash, height, time, txns) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    registry,
                    hash,
                    block.get("height").and_then(Value::as_u64).unwrap_or(0) as i64,
                    time_value,
                    txns
                ],
            )
            .context("failed to persist sqlite block")?;
            return Ok(true);
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client()?;
                let database = self.mongo_database_name()?.to_string();
                let coll = client.database(&database).collection::<Document>("blocks");
                let mut block_doc = bson::to_document(&block).context("failed to encode mongodb block")?;
                block_doc.insert("registry", registry);
                coll.update_one(
                    doc! { "registry": registry, "hash": &hash },
                    doc! { "$set": block_doc },
                )
                .upsert(true)
                .run()
                .context("failed to persist mongodb block")?;
                return Ok(true);
            });
        }

        self.data
            .blocks
            .entry(registry.to_string())
            .or_default()
            .insert(hash.clone(), block.clone());
        self.save()?;
        Ok(true)
    }

    fn get_block(&self, registry: &str, block_id: Option<BlockLookup>) -> Option<Value> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self
                .with_redis_connection(|conn, namespace| {
                    let block_hash = match block_id {
                        None => {
                            let max_height_str: Option<String> = conn
                                .get(Self::redis_max_height_key(namespace, registry))
                                .context("failed to load redis max height")?;
                            let Some(max_height_str) = max_height_str else {
                                return Ok(None);
                            };
                            conn.hget(
                                Self::redis_height_map_key(namespace, registry),
                                max_height_str,
                            )
                            .context("failed to load redis latest block hash")?
                        }
                        Some(BlockLookup::Height(height)) => conn
                            .hget(Self::redis_height_map_key(namespace, registry), height.to_string())
                            .context("failed to load redis block hash by height")?,
                        Some(BlockLookup::Hash(hash)) => Some(hash),
                    };

                    let Some(block_hash) = block_hash else {
                        return Ok(None);
                    };

                    let raw: Option<String> = conn
                        .get(Self::redis_block_key(namespace, registry, &block_hash))
                        .context("failed to load redis block")?;
                    raw.map(|raw| {
                        serde_json::from_str::<Value>(&raw).context("failed to decode redis block")
                    })
                    .transpose()
                })
                .ok()
                .flatten();
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = DbBackend::open_sqlite(path).ok()?;
            let query = match block_id {
                None => ("SELECT registry, hash, height, time, txns FROM blocks WHERE registry = ?1 ORDER BY height DESC LIMIT 1", vec![registry.to_string()]),
                Some(BlockLookup::Height(height)) => ("SELECT registry, hash, height, time, txns FROM blocks WHERE registry = ?1 AND height = ?2", vec![registry.to_string(), height.to_string()]),
                Some(BlockLookup::Hash(hash)) => ("SELECT registry, hash, height, time, txns FROM blocks WHERE registry = ?1 AND hash = ?2", vec![registry.to_string(), hash]),
            };
            let mut stmt = conn.prepare(query.0).ok()?;
            let row = stmt
                .query_row(rusqlite::params_from_iter(query.1.iter()), |row: &rusqlite::Row<'_>| {
                    Ok(json!({
                        "registry": row.get::<_, String>(0)?,
                        "hash": row.get::<_, String>(1)?,
                        "height": row.get::<_, i64>(2)?,
                        // Emit a JSON number. Databases created before the column
                        // became INTEGER stored a string, so coerce those on read —
                        // otherwise `Value::as_u64` fails downstream and the
                        // anchoring metadata's `timeISO` comes out null.
                        "time": match row.get::<_, rusqlite::types::Value>(3)? {
                            rusqlite::types::Value::Integer(value) => json!(value),
                            rusqlite::types::Value::Real(value) => json!(value as i64),
                            rusqlite::types::Value::Text(value) => value
                                .parse::<i64>()
                                .map(|parsed| json!(parsed))
                                .unwrap_or(Value::Null),
                            _ => Value::Null,
                        },
                        "txns": row.get::<_, i64>(4)?,
                    }))
                })
                .optional()
                .ok()?;
            return row;
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = self.mongo_client().ok()?;
                let database = self.mongo_database_name().ok()?.to_string();
                let coll = client.database(&database).collection::<Document>("blocks");
                let result = match block_id {
                    None => coll
                        .find(doc! { "registry": registry })
                        .sort(doc! { "height": -1 })
                        .limit(1)
                        .run()
                        .ok()
                        .and_then(|mut cursor| cursor.next().transpose().ok().flatten()),
                    Some(BlockLookup::Height(height)) => coll
                        .find_one(doc! { "registry": registry, "height": height as i64 })
                        .run()
                        .ok()
                        .flatten(),
                    Some(BlockLookup::Hash(hash)) => coll
                        .find_one(doc! { "registry": registry, "hash": hash })
                        .run()
                        .ok()
                        .flatten(),
                }?;
                return bson::from_document::<Value>(result).ok();
            });
        }

        let registry_blocks = self.data.blocks.get(registry)?;
        if registry_blocks.is_empty() {
            return None;
        }

        match block_id {
            None => registry_blocks
                .values()
                .filter_map(|block| {
                    block
                        .get("height")
                        .and_then(Value::as_u64)
                        .map(|height| (height, block.clone()))
                })
                .max_by_key(|(height, _)| *height)
                .map(|(_, block)| block),
            Some(BlockLookup::Height(height)) => registry_blocks.values().find_map(|block| {
                (block.get("height").and_then(Value::as_u64) == Some(height)).then(|| block.clone())
            }),
            Some(BlockLookup::Hash(hash)) => registry_blocks.get(&hash).cloned(),
        }
    }

    /// Whether any DID is stored, without listing them all.
    pub(crate) fn has_dids(&self, prefix: &str) -> bool {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            return self
                .with_redis_connection(|conn, namespace| {
                    Ok(!redis_scan_keys(conn, &format!("{namespace}/dids/*"), Some(1))?.is_empty())
                })
                .unwrap_or(false);
        }
        !self.list_dids(prefix, None).is_empty()
    }

    fn list_dids(&self, prefix: &str, requested: Option<&[String]>) -> Vec<String> {
        if matches!(self.backend, DbBackend::Redis { .. }) {
            if let Some(items) = requested {
                return items.to_vec();
            }

            return self
                .with_redis_connection(|conn, namespace| {
                    let mut suffixes = redis_scan_keys(conn, &format!("{namespace}/dids/*"), None)
                        .context("failed to scan redis did keys")?
                        .into_iter()
                        .filter_map(|key| key.rsplit('/').next().map(ToString::to_string))
                        .collect::<Vec<_>>();
                    suffixes.sort();
                    suffixes.dedup();
                    Ok(suffixes
                        .into_iter()
                        .map(|suffix| format!("{prefix}:{suffix}"))
                        .collect::<Vec<_>>())
                })
                .unwrap_or_default();
        }

        if let Some(items) = requested {
            return items.to_vec();
        }

        if let DbBackend::Sqlite { path } = &self.backend {
            let conn = match DbBackend::open_sqlite(path) {
                Ok(conn) => conn,
                Err(_) => return Vec::new(),
            };
            let mut stmt = match conn.prepare("SELECT id FROM dids ORDER BY id") {
                Ok(stmt) => stmt,
                Err(_) => return Vec::new(),
            };
            let rows = match stmt.query_map([], |row| row.get::<_, String>(0)) {
                Ok(rows) => rows,
                Err(_) => return Vec::new(),
            };
            return rows
                .filter_map(|row| row.ok())
                .map(|suffix| format!("{prefix}:{suffix}"))
                .collect();
        }

        if matches!(self.backend, DbBackend::Mongo { .. }) {
            return tokio::task::block_in_place(|| {
                let client = match self.mongo_client() {
                    Ok(client) => client,
                    Err(_) => return Vec::new(),
                };
                let database = match self.mongo_database_name() {
                    Ok(database) => database.to_string(),
                    Err(_) => return Vec::new(),
                };
                let rows = match client
                    .database(&database)
                    .collection::<Document>("dids")
                    .find(doc! {})
                    .run()
                {
                    Ok(rows) => rows,
                    Err(_) => return Vec::new(),
                };
                let mut ids = rows
                    .filter_map(|row| row.ok())
                    .filter_map(|row| row.get_str("id").ok().map(ToString::to_string))
                    .collect::<Vec<_>>();
                ids.sort();
                return ids
                    .into_iter()
                    .map(|suffix| format!("{prefix}:{suffix}"))
                    .collect();
            });
        }

        match requested {
            Some(items) => items.to_vec(),
            None => {
                let mut keys = self.data.dids.keys().cloned().collect::<Vec<_>>();
                keys.sort();
                keys.into_iter()
                    .map(|suffix| format!("{prefix}:{suffix}"))
                    .collect()
            }
        }
    }

    pub(crate) fn block_timestamp_bounds(&self, registry: &str, event: &EventRecord) -> (Option<Value>, Option<Value>) {
        let lower = event
            .operation
            .get("blockid")
            .and_then(Value::as_str)
            .and_then(|hash| self.get_block(registry, Some(BlockLookup::Hash(hash.to_string()))))
            .map(|block| json!({
                "time": block.get("time").cloned().unwrap_or(Value::Null),
                "timeISO": block.get("time")
                    .and_then(Value::as_u64)
                    .and_then(|time| chrono::DateTime::<chrono::Utc>::from_timestamp(time as i64, 0))
                    .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
                    .map(Value::String)
                    .unwrap_or(Value::Null),
                "blockid": block.get("hash").cloned().unwrap_or(Value::Null),
                "height": block.get("height").cloned().unwrap_or(Value::Null)
            }));

        // The block that anchored the operation is one of the chain its receipt
        // is on. A receipt on another registry than the version's has a height
        // that means nothing here.
        let upper = event.registration.as_ref().filter(|_| event.registry == registry).and_then(|reg| {
            let height = reg.get("height").and_then(Value::as_u64)?;
            let block = self.get_block(registry, Some(BlockLookup::Height(height)))?;
            let mut obj = serde_json::Map::new();
            obj.insert("time".to_string(), block.get("time").cloned().unwrap_or(Value::Null));
            obj.insert("timeISO".to_string(), block.get("time")
                .and_then(Value::as_u64)
                .and_then(|time| chrono::DateTime::<chrono::Utc>::from_timestamp(time as i64, 0))
                .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
                .map(Value::String)
                .unwrap_or(Value::Null));
            obj.insert("blockid".to_string(), block.get("hash").cloned().unwrap_or(Value::Null));
            obj.insert("height".to_string(), block.get("height").cloned().unwrap_or(Value::Null));
            if let Some(v) = reg.get("txid") { obj.insert("txid".to_string(), v.clone()); }
            if let Some(v) = reg.get("index") { obj.insert("txidx".to_string(), v.clone()); }
            if let Some(v) = reg.get("batch") { obj.insert("batchid".to_string(), v.clone()); }
            if let Some(v) = reg.get("opidx") { obj.insert("opidx".to_string(), v.clone()); }
            Some(Value::Object(obj))
        });

        (lower, upper)
    }

    pub(crate) fn build_timestamp(
        &self,
        registry: &str,
        version_id: &str,
        event: &EventRecord,
    ) -> Option<Value> {
        let (lower, upper) = self.block_timestamp_bounds(registry, event);
        if lower.is_none() && upper.is_none() {
            return None;
        }
        let mut timestamp = json!({
            "chain": registry,
            "opid": version_id
        });
        if let Some(lower) = lower {
            timestamp["lowerBound"] = lower;
        }
        if let Some(upper) = upper {
            timestamp["upperBound"] = upper;
        }
        Some(timestamp)
    }

    fn resolve_doc(&self, _config: &Config, did: &str, options: ResolveOptions) -> Result<Value> {
        let events = self.events_of(did);
        self.resolve_doc_from(did, options, &events)
    }

    /// The DID's accepted events, as `get_events` returns them. A store held
    /// in memory lends them where every event carries its operation, rather
    /// than copying the whole history for a caller that only reads it.
    pub(crate) fn events_of(&self, did: &str) -> Cow<'_, [EventRecord]> {
        if !matches!(
            self.backend,
            DbBackend::Redis { .. } | DbBackend::Sqlite { .. } | DbBackend::Mongo { .. }
        ) {
            let stored = did
                .split(':')
                .next_back()
                .and_then(|suffix| self.data.dids.get(suffix));
            if let Some(events) =
                stored.filter(|events| events.iter().all(|event| !event.operation.is_null()))
            {
                return Cow::Borrowed(events);
            }
        }
        Cow::Owned(self.get_events(did))
    }

    /// Resolves a DID from its accepted history, which the caller has read.
    pub(crate) fn resolve_doc_from(
        &self,
        did: &str,
        options: ResolveOptions,
        events: &[EventRecord],
    ) -> Result<Value> {
        let _ = did.split(':').next_back().context("invalid did suffix")?;
        validate_version_options(&options)?;
        // A retrieval alias names the same operation as its canonical CID, as for previd.
        let target_id = options
            .version_id
            .as_deref()
            .map(|id| self.canonical_reference(id));
        if events.is_empty() {
            anyhow::bail!("DID not found");
        }
        let anchor = events.first().context("did has no events")?;
        let anchor_operation = &anchor.operation;

        if anchor_operation.get("type").and_then(Value::as_str) != Some("create") {
            anyhow::bail!("first operation must be create");
        }

        let registration = anchor_operation
            .get("registration")
            .and_then(Value::as_object)
            .context("missing registration")?;
        let did_type = registration
            .get("type")
            .and_then(Value::as_str)
            .context("missing registration.type")?;
        let created = anchor_operation
            .get("created")
            .and_then(Value::as_str)
            .unwrap_or("");

        let initial_document = match did_type {
            "agent" => {
                let public_jwk = anchor_operation
                    .get("publicJwk")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                json!({
                    "@context": ["https://www.w3.org/ns/did/v1"],
                    "id": did,
                    "verificationMethod": [{
                        "id": "#key-1",
                        "controller": did,
                        "type": "EcdsaSecp256k1VerificationKey2019",
                        "publicKeyJwk": public_jwk
                    }],
                    "authentication": ["#key-1"],
                    "assertionMethod": ["#key-1"],
                    // Operations claim capabilityInvocation, and a proof
                    // purpose the document does not grant is a safeguard
                    // nothing can check. Kept identical to resolver.rs, which
                    // builds the same document on the resolution path.
                    "capabilityInvocation": ["#key-1"]
                })
            }
            "asset" => {
                json!({
                    "@context": ["https://www.w3.org/ns/did/v1"],
                    "id": did,
                    "controller": anchor_operation.get("controller").cloned().unwrap_or(Value::Null)
                })
            }
            _ => anyhow::bail!("unsupported registration.type"),
        };

        let canonical_id = anchor_operation
            .get("registration")
            .and_then(|v| v.get("prefix"))
            .and_then(Value::as_str)
            .map(|_| did.to_string());

        let mut state = ResolvedDoc {
            did_document: initial_document,
            did_document_data: anchor_operation
                .get("data")
                .cloned()
                .unwrap_or_else(|| json!({})),
            did_document_registration: Value::Object(registration.clone()),
            created: standard_datetime(created),
            updated: None,
            deleted: None,
            version_id: anchor
                .opid
                .clone()
                .unwrap_or_else(|| generate_json_cid(anchor_operation).unwrap_or_default()),
            version_sequence: 1,
            confirmed: true,
            canonical_id,
            deactivated: false,
            timestamp: None,
        };

        let anchor_registry = state
            .did_document_registration
            .get("registry")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        // The event whose blocks bound the version returned, with the registry
        // and version it was applied under: the update or deletion that made
        // the version, or none for the creation. The blocks are looked up
        // once, for the version the walk ends on.
        let mut bounded: Option<(&str, Option<&EventRecord>, &EventRecord)> = anchor_registry
            .as_deref()
            .map(|registry| (registry, None, anchor));

        // The walk keeps references into the history and copies only the
        // version it ends on.
        let mut walked = Transitions::new();
        for (event, expected_registry, event_confirmed) in history_entries(events).skip(1) {
            if target_id.as_deref() == Some(walked.version_id(&state.version_id)) {
                break;
            }

            if past_cutoff(&options, event) {
                break;
            }

            if let Some(version_sequence) = options.version_sequence {
                if walked.version_sequence(state.version_sequence) == version_sequence {
                    break;
                }
            }

            if options.confirm && !event_confirmed {
                break;
            }

            state.confirmed = event_confirmed;

            if options.verify {
                // Signature verification is handled by higher-level resolver paths.
            }

            walked.push(event);

            if let Some(registry) = expected_registry {
                bounded = Some((registry, walked.version_event(), event));
            }
        }

        let timestamp = bounded.and_then(|(registry, version, event)| {
            let version_id = match version {
                Some(version) => version
                    .opid
                    .clone()
                    .unwrap_or_else(|| generate_json_cid(&version.operation).unwrap_or_default()),
                None => state.version_id.clone(),
            };
            self.build_timestamp(registry, &version_id, event)
        });
        walked.apply(&mut state, did);
        state.timestamp = timestamp;

        // The requested operation is not in the accepted history this resolution
        // walked: unknown, displaced by a preferred sibling, or (with confirm)
        // not yet confirmed.
        if target_id
            .as_deref()
            .is_some_and(|target| target != state.version_id)
        {
            return Err(crate::resolver::not_found(
                "versionId not in accepted history",
            ));
        }

        if let Some(registration) = state.did_document_registration.as_object_mut() {
            registration.remove("opid");
            registration.remove("registration");
        }

        let mut metadata = json!({
            "created": state.created,
            "versionId": state.version_id,
            "versionSequence": state.version_sequence.to_string(),
            "confirmed": state.confirmed
        });

        if let Some(updated) = state.updated.clone() {
            metadata["updated"] = Value::String(updated);
        }
        if let Some(deleted) = state.deleted.clone() {
            metadata["deleted"] = Value::String(deleted);
        }
        if state.deactivated {
            metadata["deactivated"] = Value::Bool(true);
        }
        if let Some(canonical_id) = state.canonical_id.clone() {
            metadata["canonicalId"] = Value::String(canonical_id);
        }
        if let Some(timestamp) = state.timestamp.clone() {
            metadata["timestamp"] = timestamp;
        }

        Ok(json!({
            "didDocument": state.did_document,
            "didDocumentMetadata": metadata,
            "didDocumentData": state.did_document_data,
            "didDocumentRegistration": state.did_document_registration,
            "didResolutionMetadata": {
                "retrieved": chrono_like_now()
            }
        }))
    }
}

impl DbBackend {
    fn from_config(config: &Config) -> Self {
        match config.db.as_str() {
            "sqlite" => Self::Sqlite {
                path: config.data_dir.join("archon.db"),
            },
            "redis" => Self::Redis {
                url: env::var("ARCHON_REDIS_URL")
                    .unwrap_or_else(|_| "redis://localhost:6379".to_string()),
                namespace: "archon".to_string(),
            },
            "mongodb" => Self::Mongo {
                url: env::var("ARCHON_MONGODB_URL")
                    .unwrap_or_else(|_| "mongodb://localhost:27017".to_string()),
                database: "archon".to_string(),
            },
            _ => Self::JsonFile {
                path: config.data_dir.join("archon.json"),
            },
        }
    }

    fn load_state(&self) -> Result<JsonDbFile> {
        match self {
            Self::Memory => Ok(JsonDbFile::default()),
            Self::JsonFile { path } => match fs::read_to_string(path) {
                Ok(raw) => {
                    serde_json::from_str::<JsonDbFile>(&raw).context("failed to decode json db")
                }
                Err(_) => Ok(JsonDbFile::default()),
            },
            Self::Sqlite { path } => {
                let _ = Self::open_sqlite(path)?;
                Ok(JsonDbFile::default())
            }
            Self::Redis { .. } => Ok(JsonDbFile::default()),
            Self::Mongo { url, database, .. } => tokio::task::block_in_place(|| {
                let client =
                    MongoClient::with_uri_str(url).context("failed to connect to mongodb")?;
                let db = client.database(database);
                db.collection::<Document>("candidates")
                    .create_index(
                        IndexModel::builder()
                            .keys(doc! { "id": 1 })
                            .options(IndexOptions::builder().unique(true).build())
                            .build(),
                    )
                    .run()?;
                db.collection::<Document>("dids")
                    .create_index(IndexModel::builder().keys(doc! { "id": 1 }).build())
                    .run()
                    .context("failed to initialize mongodb did index")?;
                db.collection::<Document>("blocks")
                    .create_index(
                        IndexModel::builder()
                            .keys(doc! { "registry": 1, "height": -1 })
                            .build(),
                    )
                    .run()
                    .context("failed to initialize mongodb block height index")?;
                db.collection::<Document>("blocks")
                    .create_index(
                        IndexModel::builder()
                            .keys(doc! { "registry": 1, "hash": 1 })
                            .options(IndexOptions::builder().unique(Some(true)).build())
                            .build(),
                    )
                    .run()
                    .context("failed to initialize mongodb block hash index")?;
                db.collection::<Document>("operations")
                    .create_index(
                        IndexModel::builder()
                            .keys(doc! { "opid": 1 })
                            .options(IndexOptions::builder().unique(Some(true)).build())
                            .build(),
                    )
                    .run()
                    .context("failed to initialize mongodb op index")?;
                let queue = db.collection::<Document>("queue");
                queue
                    .create_index(
                        IndexModel::builder()
                            .keys(doc! { "registry": 1, "_id": 1 })
                            .build(),
                    )
                    .run()
                    .context("failed to initialize mongodb queue index")?;
                move_legacy_mongo_queues(&queue)?;
                Ok(JsonDbFile::default())
            }),
        }
    }

    fn save_state(&self, data: &JsonDbFile) -> Result<()> {
        match self {
            Self::Memory => Ok(()),
            Self::JsonFile { path } => {
                if let Some(parent) = path.parent() {
                    fs::create_dir_all(parent)
                        .with_context(|| format!("failed to create {}", parent.display()))?;
                }
                let body = encode_json_db_with_indent(data)?;
                fs::write(path, body).with_context(|| format!("failed to write {}", path.display()))
            }
            Self::Sqlite { path } => {
                let _ = Self::open_sqlite(path)?;
                let _ = data;
                anyhow::bail!("sqlite snapshot persistence is disabled; use direct table operations")
            }
            Self::Redis { url, namespace } => {
                let client =
                    redis::Client::open(url.as_str()).context("failed to open redis client")?;
                let mut conn = client
                    .get_connection()
                    .context("failed to connect to redis")?;
                let keyspace_size = redis_scan_keys(&mut conn, &format!("{namespace}/*"), None)
                    .context("failed to scan redis namespace for guardrail")?
                    .len();
                let _ = data;
                anyhow::bail!(
                    "full redis snapshot persistence is disabled for safety; refusing to rewrite namespace `{namespace}` containing {keyspace_size} keys"
                )
            }
            Self::Mongo { .. } => {
                anyhow::bail!("mongodb snapshot persistence is disabled; use direct collection operations")
            }
        }
    }

    fn open_sqlite(path: &PathBuf) -> Result<Connection> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .with_context(|| format!("failed to create {}", parent.display()))?;
        }
        let conn = Connection::open(path)
            .with_context(|| format!("failed to open sqlite db {}", path.display()))?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS candidates (id TEXT PRIMARY KEY, events TEXT NOT NULL)",
            [],
        )?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS dids (
                id TEXT PRIMARY KEY,
                events TEXT NOT NULL
            )",
            [],
        )
        .context("failed to initialize sqlite did schema")?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS queue (
                id TEXT PRIMARY KEY,
                ops TEXT NOT NULL
            )",
            [],
        )
        .context("failed to initialize sqlite queue schema")?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS blocks (
                registry TEXT NOT NULL,
                hash TEXT NOT NULL,
                height INTEGER NOT NULL,
                time INTEGER NOT NULL,
                txns INTEGER NOT NULL,
                PRIMARY KEY (registry, hash)
            )",
            [],
        )
        .context("failed to initialize sqlite blocks schema")?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_registry_height ON blocks (registry, height)",
            [],
        )
        .context("failed to initialize sqlite block height index")?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS operations (
                opid TEXT PRIMARY KEY,
                operation TEXT NOT NULL
            )",
            [],
        )
        .context("failed to initialize sqlite operations schema")?;
        Ok(conn)
    }

}

impl GatekeeperDb for JsonDb {
    fn add_create_event(&mut self, did: &str, event: EventRecord) -> Result<String> {
        JsonDb::add_create_event(self, did, event)
    }
    fn add_followup_event(&mut self, did: &str, event: EventRecord) -> Result<bool> {
        JsonDb::add_followup_event(self, did, event)
    }
    fn get_events(&self, did: &str) -> Vec<EventRecord> {
        JsonDb::get_events(self, did)
    }
    fn set_events(&mut self, did: &str, events: Vec<EventRecord>) -> Result<()> {
        JsonDb::set_events(self, did, events)
    }
    fn delete_events(&mut self, did: &str) -> Result<()> {
        JsonDb::delete_events(self, did)
    }
    fn reset_db(&mut self) -> Result<()> {
        JsonDb::reset_db(self)
    }
    fn add_operation(&mut self, opid: &str, operation: Value) -> Result<()> {
        JsonDb::add_operation(self, opid, operation)
    }
    fn get_operation(&self, opid: &str) -> Option<Value> {
        JsonDb::get_operation(self, opid)
    }
    fn queue_operation(&mut self, registry: &str, operation: Value) -> Result<usize> {
        JsonDb::queue_operation(self, registry, operation)
    }
    fn get_queue(&self, registry: &str) -> Vec<Value> {
        JsonDb::get_queue(self, registry)
    }
    fn clear_queue(&mut self, registry: &str, operations: &[Value]) -> Result<bool> {
        JsonDb::clear_queue(self, registry, operations)
    }
    fn add_block(&mut self, registry: &str, block: Value) -> Result<bool> {
        JsonDb::add_block(self, registry, block)
    }
    fn get_block(&self, registry: &str, block_id: Option<BlockLookup>) -> Option<Value> {
        JsonDb::get_block(self, registry, block_id)
    }
    fn list_dids(&self, prefix: &str, requested: Option<&[String]>) -> Vec<String> {
        JsonDb::list_dids(self, prefix, requested)
    }
    fn resolve_doc(&self, config: &Config, did: &str, options: ResolveOptions) -> Result<Value> {
        JsonDb::resolve_doc(self, config, did, options)
    }
}

#[cfg(test)]
mod startup_read_tests {
    use super::*;

    // Clearing part of a long queue used to delete the queue and then fail to
    // push the rest back: one RPUSH cannot carry more than a few thousand
    // entries. Everything not yet sent was lost (#1644).
    #[test]
    #[ignore = "requires isolated Redis via ARCHON_TEST_REDIS_URL"]
    fn redis_partial_queue_clear_keeps_the_rest() -> Result<()> {
        let url = env::var("ARCHON_TEST_REDIS_URL")?;
        let client = redis::Client::open(url.as_str())?;
        let directory = tempfile::tempdir()?;
        let namespace = format!(
            "queue-test-{}",
            directory.path().file_name().unwrap().to_string_lossy()
        );
        let mut db = JsonDb {
            backend: DbBackend::Redis {
                url,
                namespace: namespace.clone(),
            },
            data: JsonDbFile::default(),
            redis_connection: Some(StdMutex::new(client.get_connection()?)),
            event_index: Default::default(),
        };
        let operation = |index: usize| json!({"type": "create", "n": index, "proof": {"proofValue": format!("proof-{index}")}});
        let numbers = |queue: &[Value]| queue.iter().map(|value| value["n"].as_u64().unwrap() as usize).collect::<Vec<_>>();
        let total = 20_000;
        {
            let mut conn = client.get_connection()?;
            let key = JsonDb::redis_queue_key(&namespace, "hyperswarm");
            for start in (0..total).step_by(1000) {
                let rows: Vec<String> = (start..start + 1000).map(|index| operation(index).to_string()).collect();
                let _: usize = conn.rpush(&key, rows)?;
            }
        }
        assert_eq!(db.get_queue("hyperswarm").len(), total);

        // The head of the queue, as a mediator clears it.
        let head: Vec<Value> = (0..1000).map(operation).collect();
        assert!(db.clear_queue("hyperswarm", &head)?);
        assert_eq!(numbers(&db.get_queue("hyperswarm")), (1000..total).collect::<Vec<_>>());

        // Entries that are not the head, leaving far more than one call can push back.
        let scattered: Vec<Value> = (1000..3000).step_by(2).map(operation).collect();
        assert!(db.clear_queue("hyperswarm", &scattered)?);
        let expected: Vec<usize> = (1000..total).filter(|index| *index >= 3000 || index % 2 == 1).collect();
        assert_eq!(numbers(&db.get_queue("hyperswarm")), expected);

        // Entries that are not queued change nothing.
        assert!(db.clear_queue("hyperswarm", &[operation(total + 5)])?);
        assert_eq!(db.get_queue("hyperswarm").len(), expected.len());

        let rest: Vec<Value> = expected.iter().map(|index| operation(*index)).collect();
        assert!(db.clear_queue("hyperswarm", &rest)?);
        assert!(db.get_queue("hyperswarm").is_empty());

        // A repeated entry at the head is not the sequence asked for. Trimming
        // two entries here would remove both copies of 1 and leave 2 queued.
        for index in [1, 1, 2, 3] {
            db.queue_operation("hyperswarm", operation(index))?;
        }
        assert!(db.clear_queue("hyperswarm", &[operation(1), operation(2)])?);
        assert_eq!(numbers(&db.get_queue("hyperswarm")), [3]);
        // Asked for out of order, the entries are still removed.
        for index in [4, 5] {
            db.queue_operation("hyperswarm", operation(index))?;
        }
        assert!(db.clear_queue("hyperswarm", &[operation(4), operation(3)])?);
        assert_eq!(numbers(&db.get_queue("hyperswarm")), [5]);
        assert!(db.clear_queue("hyperswarm", &[operation(5)])?);
        Ok(())
    }

    #[test]
    #[ignore = "requires isolated Redis via ARCHON_TEST_REDIS_URL"]
    fn redis_batched_histories_match_individual_reads() -> Result<()> {
        let url = env::var("ARCHON_TEST_REDIS_URL")?;
        let client = redis::Client::open(url.as_str())?;
        let mut conn = client.get_connection()?;
        let directory = tempfile::tempdir()?;
        let namespace = format!(
            "startup-test-{}",
            directory.path().file_name().unwrap().to_string_lossy()
        );
        let operation = json!({"type": "create", "data": {"test": true}});
        let op_key = JsonDb::redis_operation_key(&namespace, "op");
        let _: () = conn.set(&op_key, operation.to_string())?;
        let mut dids = Vec::new();
        let mut keys = vec![op_key];
        // Cross the batch boundary; include inline operations, shared cached
        // operations, missing cache entries, and a missing DID.
        for index in 0..257 {
            let did = format!("did:cid:test-{index}");
            let key = JsonDb::redis_did_key(&namespace, &did)?;
            for event in [
                json!({"registry": "hyperswarm", "time": "now", "opid": "op"}),
                json!({"registry": "hyperswarm", "time": "now", "operation": operation}),
                json!({"registry": "hyperswarm", "time": "now", "opid": "missing"}),
            ] {
                let _: usize = conn.rpush(&key, event.to_string())?;
            }
            dids.push(did);
            keys.push(key);
        }
        dids.push("did:cid:absent".to_string());
        let db = JsonDb {
            backend: DbBackend::Redis {
                url,
                namespace: namespace.clone(),
            },
            data: JsonDbFile::default(),
            redis_connection: Some(StdMutex::new(client.get_connection()?)),
            event_index: Default::default(),
        };
        let batch = db.get_histories(&dids)?;
        for did in &dids {
            assert!(
                batch[did] == db.get_events(did),
                "batch differs from individual read"
            );
        }
        let bad_key = JsonDb::redis_did_key(&namespace, &dids[0])?;
        let _: usize = conn.rpush(&bad_key, "malformed JSON")?;
        assert!(
            db.get_histories(&dids).is_err(),
            "startup must propagate corrupt storage"
        );
        let _: usize = conn.del(keys)?;
        Ok(())
    }
}

#[cfg(test)]
mod event_time_tests {
    use super::*;

    #[test]
    fn cutoff_compares_event_instants_and_preserves_ordinal_precedence() {
        let mut event = value_to_event_record(&serde_json::json!({
            "registry": "hyperswarm", "time": "2026-09-04T00:51:32.807000001Z",
            "ordinal": [42], "operation": { "proof": { "created": "2026-09-17T00:00:00Z" } }
        }));
        let mut options = ResolveOptions {
            version_time: Some("2026-09-03T20:51:32.807-04:00".to_string()),
            ..Default::default()
        };
        assert!(!past_cutoff(&options, &event));
        options.version_time = Some("2026-09-04T00:51:32.806Z".to_string());
        assert!(past_cutoff(&options, &event));
        for registry in ["local", "BTC:signet"] {
            event.registry = registry.to_string();
            event.time = "2026-09-17T17:53:05.466Z".to_string();
            options.version_time = Some("2026-09-04T00:51:33Z".to_string());
            assert!(past_cutoff(&options, &event));
        }
        // Chain ordering still takes precedence over the time cutoff.
        options.version_ordinal = Some(("BTC:signet".to_string(), vec![43]));
        assert!(!past_cutoff(&options, &event));
    }
}
