//! Pure interpretation of accepted predecessor-ordered histories.
use crate::store::{standard_datetime, ResolvedDoc};
use crate::{generate_json_cid, is_unanchored_registry, EventRecord};
use serde_json::{json, Value};
use std::borrow::Cow;

// Called for every event of a walk over a history, so it looks the fields up
// directly: `Value::pointer` allocates a string for each path segment.
fn registry_after<'a>(registry: Option<&'a str>, operation: &'a Value) -> Option<&'a str> {
    if operation.get("type").and_then(Value::as_str) == Some("update") {
        operation
            .get("doc")
            .and_then(|doc| doc.get("didDocumentRegistration"))
            .and_then(|registration| registration.get("registry"))
            .and_then(Value::as_str)
            .or(registry)
    } else {
        registry
    }
}

pub(crate) fn expected_registry_for_index(events: &[EventRecord], index: usize) -> Option<String> {
    let mut registry = events
        .first()
        .and_then(|event| event.operation.pointer("/registration/registry"))
        .and_then(Value::as_str);
    for event in events.iter().take(index).skip(1) {
        registry = registry_after(registry, &event.operation);
    }
    registry.map(ToString::to_string)
}

// Expose the predecessor registry before applying the operation's migration.
// Public genesis confirmation is unconditional; chain anchoring is not.
pub(crate) fn history_entries(
    events: &[EventRecord],
) -> impl Iterator<Item = (&EventRecord, Option<&str>, bool)> {
    let registry = events
        .first()
        .and_then(|event| event.operation.pointer("/registration/registry"))
        .and_then(Value::as_str);
    events
        .iter()
        .enumerate()
        .scan((registry, true), |(registry, confirmed), (index, event)| {
            if index > 0 {
                *confirmed = *confirmed && Some(event.registry.as_str()) == *registry;
            }
            let entry = (event, *registry, *confirmed);
            *registry = registry_after(*registry, &event.operation);
            Some(entry)
        })
}

// Scan the whole confirmed prefix, independently of the selected controller cutoff.
pub(crate) fn has_anchored_prefix(events: &[EventRecord]) -> bool {
    let mut anchored = false;
    for (event, expected, confirmed) in history_entries(events) {
        if !confirmed {
            break;
        }
        if Some(event.registry.as_str()) == expected && !is_unanchored_registry(&event.registry) {
            if !crate::proofs::record_has_chain_metadata(event) {
                return false;
            }
            anchored = true;
        }
    }
    anchored
}

// Whether two accepted histories differ at most in the receipt of their shared
// creation, where neither receipt is on a chain. Authorization by a controller
// never reads such a receipt: a creation is confirmed unconditionally, no
// resolution cutoff excludes it, and only a receipt on a chain registry can
// anchor the controller's prefix (`has_anchored_prefix`).
pub(crate) fn differs_only_in_unanchored_creation_receipt(
    before: &[EventRecord],
    after: &[EventRecord],
) -> bool {
    match (before.split_first(), after.split_first()) {
        (Some((first, rest)), Some((next, remaining))) => {
            first.operation["type"] == "create"
                && is_unanchored_registry(&first.registry)
                && is_unanchored_registry(&next.registry)
                && first.operation == next.operation
                && rest == remaining
        }
        _ => false,
    }
}

pub(crate) fn apply_transition(
    state: &mut ResolvedDoc,
    event: &EventRecord,
    did: &str,
    operation_time: String,
) {
    let operation = &event.operation;
    match operation.get("type").and_then(Value::as_str) {
        Some("update") => {
            state.version_sequence += 1;
            state.version_id = event
                .opid
                .clone()
                .unwrap_or_else(|| generate_json_cid(operation).unwrap_or_default());
            state.updated = Some(operation_time);
            if let Some(next_doc) = operation.get("doc") {
                if let Some(doc) = next_doc.get("didDocument") {
                    state.did_document = doc.clone();
                }
                if let Some(data) = next_doc.get("didDocumentData") {
                    state.did_document_data = data.clone();
                }
                if let Some(registration) = next_doc.get("didDocumentRegistration") {
                    state.did_document_registration = registration.clone();
                }
            }
            state.deactivated = false;
        }
        Some("delete") => {
            state.version_sequence += 1;
            state.version_id = event
                .opid
                .clone()
                .unwrap_or_else(|| generate_json_cid(operation).unwrap_or_default());
            state.deleted = Some(operation_time);
            state.updated = None;
            state.did_document = json!({ "id": did });
            state.did_document_data = json!({});
            state.deactivated = true;
        }
        _ => {}
    }
}

// A document component as a run of transitions leaves it.
#[derive(Clone, Copy)]
enum Component<'a> {
    Unchanged,
    Set(&'a Value),
    Cleared,
}

/// What `apply_transition` leaves after a run of events, held as references
/// into the history. Resolution walks the prefix of a history up to the
/// version it returns, and replay resolves at each position of a history, so
/// copying the document at every step would make replay quadratic in copies.
/// `apply` copies only the components of the version the walk ends on.
pub(crate) struct Transitions<'a> {
    applied: usize,
    version: Option<&'a EventRecord>,
    version_id: Option<Cow<'a, str>>,
    document: Component<'a>,
    data: Component<'a>,
    registration: Option<&'a Value>,
    // `Some(None)` where a deletion cleared the update time.
    updated: Option<Option<&'a str>>,
    deleted: Option<&'a str>,
    deactivated: Option<bool>,
}

impl<'a> Transitions<'a> {
    pub(crate) fn new() -> Self {
        Self {
            applied: 0,
            version: None,
            version_id: None,
            document: Component::Unchanged,
            data: Component::Unchanged,
            registration: None,
            updated: None,
            deleted: None,
            deactivated: None,
        }
    }

    /// The version ID after the events pushed so far, or `initial` before any.
    pub(crate) fn version_id<'b>(&'b self, initial: &'b str) -> &'b str {
        self.version_id.as_deref().unwrap_or(initial)
    }

    /// The update or deletion that made the version after the events pushed
    /// so far, or `None` before any.
    pub(crate) fn version_event(&self) -> Option<&'a EventRecord> {
        self.version
    }

    /// The version sequence after the events pushed so far.
    pub(crate) fn version_sequence(&self, initial: usize) -> usize {
        initial + self.applied
    }

    pub(crate) fn push(&mut self, event: &'a EventRecord) {
        let operation = &event.operation;
        let kind = operation.get("type").and_then(Value::as_str);
        if !matches!(kind, Some("update" | "delete")) {
            return;
        }
        self.applied += 1;
        self.version = Some(event);
        self.version_id = Some(match event.opid.as_deref() {
            Some(opid) => Cow::Borrowed(opid),
            None => Cow::Owned(generate_json_cid(operation).unwrap_or_default()),
        });
        if kind == Some("update") {
            self.updated = Some(Some(&event.time));
            if let Some(next_doc) = operation.get("doc") {
                if let Some(doc) = next_doc.get("didDocument") {
                    self.document = Component::Set(doc);
                }
                if let Some(data) = next_doc.get("didDocumentData") {
                    self.data = Component::Set(data);
                }
                if let Some(registration) = next_doc.get("didDocumentRegistration") {
                    self.registration = Some(registration);
                }
            }
            self.deactivated = Some(false);
        } else {
            self.deleted = Some(&event.time);
            self.updated = Some(None);
            self.document = Component::Cleared;
            self.data = Component::Cleared;
            self.deactivated = Some(true);
        }
    }

    /// Applies the events pushed so far to `state`, as `apply_transition`
    /// applied one at a time would.
    pub(crate) fn apply(self, state: &mut ResolvedDoc, did: &str) {
        state.version_sequence += self.applied;
        if let Some(version_id) = self.version_id {
            state.version_id = version_id.into_owned();
        }
        if let Some(updated) = self.updated {
            state.updated = updated.map(standard_datetime);
        }
        if let Some(deleted) = self.deleted {
            state.deleted = Some(standard_datetime(deleted));
        }
        match self.document {
            Component::Unchanged => {}
            Component::Set(doc) => state.did_document = doc.clone(),
            Component::Cleared => state.did_document = json!({ "id": did }),
        }
        match self.data {
            Component::Unchanged => {}
            Component::Set(data) => state.did_document_data = data.clone(),
            Component::Cleared => state.did_document_data = json!({}),
        }
        if let Some(registration) = self.registration {
            state.did_document_registration = registration.clone();
        }
        if let Some(deactivated) = self.deactivated {
            state.deactivated = deactivated;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(opid: Option<&str>, time: &str, operation: Value) -> EventRecord {
        EventRecord {
            registry: "hyperswarm".to_string(),
            time: time.to_string(),
            ordinal: None,
            operation,
            opid: opid.map(ToString::to_string),
            did: None,
            registration: None,
        }
    }

    fn initial() -> ResolvedDoc {
        ResolvedDoc {
            did_document: json!({ "id": "did:cid:test", "controller": "did:cid:owner" }),
            did_document_data: json!({ "start": true }),
            did_document_registration: json!({ "version": 1, "type": "asset", "registry": "local" }),
            created: "2026-01-01T00:00:00Z".to_string(),
            updated: None,
            deleted: None,
            version_id: "create".to_string(),
            version_sequence: 1,
            confirmed: true,
            canonical_id: None,
            deactivated: false,
            timestamp: None,
        }
    }

    fn summary(state: &ResolvedDoc) -> Value {
        json!([
            state.did_document,
            state.did_document_data,
            state.did_document_registration,
            state.updated,
            state.deleted,
            state.version_id,
            state.version_sequence,
            state.deactivated,
        ])
    }

    #[test]
    fn transitions_match_apply_transition_at_every_prefix() {
        let did = "did:cid:test";
        let events = vec![
            event(
                Some("a"),
                "2026-01-02T00:00:00.123Z",
                json!({
                    "type": "update",
                    "doc": { "didDocumentData": { "a": 1 } }
                }),
            ),
            event(
                Some("b"),
                "2026-01-03T00:00:00Z",
                json!({
                    "type": "update",
                    "doc": {
                        "didDocument": { "id": did, "controller": "did:cid:other" },
                        "didDocumentRegistration": { "version": 1, "type": "asset", "registry": "hyperswarm" }
                    }
                }),
            ),
            event(
                Some("c"),
                "2026-01-04T00:00:00Z",
                json!({ "type": "update" }),
            ),
            event(
                None,
                "2026-01-05T00:00:00Z",
                json!({ "type": "delete", "did": did }),
            ),
            event(
                Some("e"),
                "2026-01-06T00:00:00Z",
                json!({ "type": "create" }),
            ),
            event(
                Some("f"),
                "2026-01-07T00:00:00Z",
                json!({
                    "type": "update",
                    "doc": { "didDocumentData": { "f": 1 } }
                }),
            ),
            event(
                Some("g"),
                "2026-01-08T00:00:00Z",
                json!({ "type": "delete", "did": did }),
            ),
        ];
        for end in 0..=events.len() {
            let mut stepwise = initial();
            let mut walked = Transitions::new();
            for event in &events[..end] {
                apply_transition(&mut stepwise, event, did, standard_datetime(&event.time));
                walked.push(event);
                assert_eq!(walked.version_id("create"), stepwise.version_id);
                assert_eq!(walked.version_sequence(1), stepwise.version_sequence);
            }
            let mut batched = initial();
            walked.apply(&mut batched, did);
            assert_eq!(summary(&batched), summary(&stepwise), "after {end} events");
        }
    }
}
