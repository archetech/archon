use std::collections::{BTreeSet, HashMap};
use std::ops::Bound;
use std::sync::Arc;

use serde_json::Value;

/// The controller under which the index lists a resolved document, if any.
/// Only assets are listed: an agent's document can name the agent itself as
/// its controller. Deactivated assets and assets with `validUntil` are left
/// out, which are the rules a wallet applies to the assets it owns.
pub(crate) fn listed_controller(doc: &Value) -> Option<&str> {
    let registration = doc.get("didDocumentRegistration")?;
    if registration.get("type").and_then(Value::as_str) != Some("asset") {
        return None;
    }
    if registration
        .get("validUntil")
        .is_some_and(|value| !value.is_null())
    {
        return None;
    }
    if doc
        .get("didDocumentMetadata")
        .and_then(|metadata| metadata.get("deactivated"))
        .and_then(Value::as_bool)
        == Some(true)
    {
        return None;
    }
    doc.get("didDocument")
        .and_then(|document| document.get("controller"))
        .and_then(Value::as_str)
        .filter(|controller| !controller.is_empty())
}

/// The DIDs each controller controls, in ascending DID order, kept from the
/// same resolved documents as the search index.
#[derive(Default)]
pub(crate) struct ControllerIndex {
    controller_of: HashMap<Arc<str>, Arc<str>>,
    by_controller: HashMap<Arc<str>, BTreeSet<Arc<str>>>,
}

impl ControllerIndex {
    pub(crate) fn store(&mut self, did: &str, doc: &Value) {
        let controller = listed_controller(doc);
        if controller == self.controller_of.get(did).map(|c| c.as_ref()) {
            return;
        }
        self.delete(did);
        let Some(controller) = controller else {
            return;
        };
        let did: Arc<str> = Arc::from(did);
        let controller: Arc<str> = Arc::from(controller);
        self.by_controller
            .entry(controller.clone())
            .or_default()
            .insert(did.clone());
        self.controller_of.insert(did, controller);
    }

    pub(crate) fn delete(&mut self, did: &str) {
        let Some(controller) = self.controller_of.remove(did) else {
            return;
        };
        if let Some(dids) = self.by_controller.get_mut(&controller) {
            dids.remove(did);
            if dids.is_empty() {
                self.by_controller.remove(&controller);
            }
        }
    }

    pub(crate) fn clear(&mut self) {
        self.controller_of.clear();
        self.by_controller.clear();
    }

    /// Up to `limit` DIDs that `controller` controls, after `after` in
    /// ascending order, and whether more follow.
    pub(crate) fn page(
        &self,
        controller: &str,
        after: Option<&str>,
        limit: usize,
    ) -> (Vec<String>, bool) {
        let Some(dids) = self.by_controller.get(controller) else {
            return (Vec::new(), false);
        };
        let start = match after {
            Some(after) => Bound::Excluded(after),
            None => Bound::Unbounded,
        };
        let mut rest = dids
            .range::<str, _>((start, Bound::Unbounded))
            .map(|did| did.to_string());
        let page: Vec<String> = rest.by_ref().take(limit).collect();
        let more = rest.next().is_some();
        (page, more)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn asset(controller: &str) -> Value {
        json!({
            "didDocument": { "controller": controller },
            "didDocumentMetadata": {},
            "didDocumentRegistration": { "type": "asset" },
        })
    }

    #[test]
    fn lists_assets_by_controller_in_did_order() {
        let mut index = ControllerIndex::default();
        index.store("did:cid:c", &asset("did:cid:a"));
        index.store("did:cid:b", &asset("did:cid:a"));
        index.store("did:cid:d", &asset("did:cid:a"));
        assert_eq!(
            index.page("did:cid:a", None, 2),
            (vec!["did:cid:b".to_string(), "did:cid:c".to_string()], true)
        );
        assert_eq!(
            index.page("did:cid:a", Some("did:cid:c"), 2),
            (vec!["did:cid:d".to_string()], false)
        );
    }

    #[test]
    fn moves_a_transferred_asset_and_drops_one_that_is_no_longer_listed() {
        let mut index = ControllerIndex::default();
        index.store("did:cid:x", &asset("did:cid:a"));
        index.store("did:cid:x", &asset("did:cid:b"));
        assert_eq!(index.page("did:cid:a", None, 10), (vec![], false));
        assert_eq!(
            index.page("did:cid:b", None, 10),
            (vec!["did:cid:x".to_string()], false)
        );

        let mut deleted = asset("did:cid:b");
        deleted["didDocumentMetadata"]["deactivated"] = json!(true);
        index.store("did:cid:x", &deleted);
        assert_eq!(index.page("did:cid:b", None, 10), (vec![], false));
        assert!(index.by_controller.is_empty());
    }

    #[test]
    fn leaves_out_agents_and_expiring_assets() {
        let agent = json!({
            "didDocument": { "controller": "did:cid:a" },
            "didDocumentRegistration": { "type": "agent" },
        });
        assert_eq!(listed_controller(&agent), None);
        let mut expiring = asset("did:cid:a");
        expiring["didDocumentRegistration"]["validUntil"] = json!("2099-01-01T00:00:00Z");
        assert_eq!(listed_controller(&expiring), None);
        assert_eq!(listed_controller(&asset("did:cid:a")), Some("did:cid:a"));
    }
}
