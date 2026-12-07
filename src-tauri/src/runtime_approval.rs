use serde_json::Value;
use std::collections::HashMap;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const MAX_PENDING: usize = 64;
const MAX_CALL_ID_BYTES: usize = 512;

/// Read-only projection of a single running OMP activation. Keeps no tool args,
/// reason, or names, and never requests or supplies any approval.
pub(super) struct RuntimeApprovals {
    launched_at_ms: i128,
    activation_at_ms: Option<i128>,
    pending: HashMap<String, Option<String>>,
    saturated: bool,
}

impl RuntimeApprovals {
    pub(super) fn new(launched_at: OffsetDateTime) -> Self {
        Self {
            launched_at_ms: launched_at.unix_timestamp_nanos().div_euclid(1_000_000),
            activation_at_ms: None,
            pending: HashMap::new(),
            saturated: false,
        }
    }

    pub(super) fn fresh(&self) -> Self {
        Self {
            launched_at_ms: self.launched_at_ms,
            activation_at_ms: None,
            pending: HashMap::new(),
            saturated: false,
        }
    }

    pub(super) fn invalidate(&mut self) {
        self.activation_at_ms = None;
        self.pending.clear();
        self.saturated = false;
    }

    pub(super) fn waiting(&self) -> bool {
        !self.saturated && !self.pending.is_empty()
    }

    pub(super) fn observe(&mut self, record: &Value) {
        match record.get("type").and_then(Value::as_str) {
            Some("custom") => match record.get("customType").and_then(Value::as_str) {
                Some("session_activation") => {
                    self.pending.clear();
                    self.saturated = false;
                    self.activation_at_ms = moment(record.get("timestamp"))
                        .filter(|timestamp| *timestamp >= self.launched_at_ms);
                }
                Some("session_exit") => {
                    self.pending.clear();
                    self.activation_at_ms = None;
                }
                Some("tool_approval_requested") => self.observe_request(record),
                Some("tool_approval_resolved") => {
                    if let Some(call) = call_id(record.pointer("/data/toolCallId")) {
                        if record
                            .pointer("/data/approved")
                            .and_then(Value::as_bool)
                            .is_some()
                        {
                            self.pending.remove(call);
                        }
                    }
                }
                _ => {}
            },
            Some("reset_boundary") => {
                self.pending.clear();
                self.saturated = false;
            }
            Some("message") => {
                let message = record.get("message").unwrap_or(record);
                match message.get("role").and_then(Value::as_str) {
                    Some("toolResult") => {
                        if let Some(call) = call_id(message.get("toolCallId")) {
                            self.pending
                                .retain(|id, parent| id != call && parent.as_deref() != Some(call));
                        }
                    }
                    Some("assistant")
                        if matches!(
                            message.get("stopReason").and_then(Value::as_str),
                            Some("stop" | "endTurn" | "length" | "aborted" | "error")
                        ) =>
                    {
                        self.pending.clear();
                        self.saturated = false;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    fn observe_request(&mut self, record: &Value) {
        let Some(activation) = self.activation_at_ms else {
            return;
        };
        if self.saturated
            || moment(record.pointer("/data/requestedAt")).is_none_or(|when| when < activation)
        {
            return;
        }
        let Some(id) = call_id(record.pointer("/data/toolCallId")) else {
            return;
        };
        let parent = call_id(record.pointer("/data/parentToolCallId"));
        if self.pending.len() >= MAX_PENDING && !self.pending.contains_key(id) {
            self.pending.clear();
            self.saturated = true;
            return;
        }
        self.pending
            .insert(id.to_owned(), parent.map(str::to_owned));
    }
}

fn call_id(value: Option<&Value>) -> Option<&str> {
    let text = value?.as_str()?;
    (text.len() <= MAX_CALL_ID_BYTES && !text.trim().is_empty()).then_some(text)
}

fn moment(value: Option<&Value>) -> Option<i128> {
    let text = value?.as_str()?;
    if text.len() > 64 {
        return None;
    }
    OffsetDateTime::parse(text, &Rfc3339)
        .ok()
        .map(|time| time.unix_timestamp_nanos().div_euclid(1_000_000))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const LAUNCH: &str = "2026-11-30T16:06:42.200Z";
    const ACTIVE: &str = "2026-11-30T16:06:42.335Z";
    const REQUEST: &str = "2026-11-30T16:06:42.437Z";

    fn tracker() -> RuntimeApprovals {
        RuntimeApprovals::new(OffsetDateTime::parse(LAUNCH, &Rfc3339).unwrap())
    }

    fn activation(at: &str) -> Value {
        json!({"type":"custom","customType":"session_activation","timestamp":at})
    }

    fn request(id: &str, parent: Option<&str>, at: &str) -> Value {
        json!({"type":"custom","customType":"tool_approval_requested","data":{
            "toolCallId":id, "parentToolCallId":parent, "requestedAt":at
        }})
    }

    fn resolve(id: &str, approved: bool) -> Value {
        json!({"type":"custom","customType":"tool_approval_resolved","data":{
            "toolCallId":id, "approved":approved
        }})
    }

    fn result(id: &str) -> Value {
        json!({"type":"message","message":{"role":"toolResult", "toolCallId":id}})
    }

    #[test]
    fn only_the_current_persisted_runtime_activation_can_raise_an_alert() {
        let mut tracker = tracker();
        tracker.observe(&request("unscoped", None, REQUEST));
        assert!(!tracker.waiting());
        tracker.observe(&activation("2026-11-29T16:00:00.000Z"));
        tracker.observe(&request("history", None, REQUEST));
        assert!(!tracker.waiting());
        tracker.observe(&activation(ACTIVE));
        tracker.observe(&request("copied-old-request", None, LAUNCH));
        assert!(!tracker.waiting());
        tracker.observe(&request("live", None, REQUEST));
        assert!(tracker.waiting());
        tracker.observe(&json!({"type":"custom","customType":"session_exit"}));
        tracker.observe(&request("late", None, REQUEST));
        assert!(!tracker.waiting());
    }

    #[test]
    fn a_matching_call_or_parent_result_clears_only_the_right_pending_work() {
        let mut tracker = tracker();
        tracker.observe(&activation(ACTIVE));
        tracker.observe(&request("first", None, REQUEST));
        tracker.observe(&request("nested", Some("parent"), REQUEST));
        tracker.observe(&request("nested", Some("parent"), REQUEST));
        tracker.observe(&result("unrelated"));
        assert_eq!(tracker.pending.len(), 2);
        tracker.observe(&resolve("first", false));
        assert!(tracker.waiting());
        tracker.observe(&result("parent"));
        assert!(!tracker.waiting());
        tracker.observe(&request("last", None, REQUEST));
        tracker.observe(&resolve("last", true));
        assert!(!tracker.waiting());
    }

    #[test]
    fn ambiguous_overflow_and_session_reset_never_leave_a_stranded_alert() {
        let mut tracker = tracker();
        tracker.observe(&activation(ACTIVE));
        for n in 0..=MAX_PENDING {
            tracker.observe(&request(&n.to_string(), None, REQUEST));
        }
        assert!(!tracker.waiting());
        tracker.observe(&request("unknown", None, REQUEST));
        assert!(!tracker.waiting());
        tracker.observe(&json!({"type":"reset_boundary"}));
        tracker.observe(&request("new", None, REQUEST));
        assert!(tracker.waiting());
        tracker.observe(&activation("2026-11-30T16:06:43.000Z"));
        assert!(!tracker.waiting());
    }
}
