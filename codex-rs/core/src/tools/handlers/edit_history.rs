//! Native model-facing edits. The append-only transcript retains both the
//! original result and the edit. Only a sampling copy is shortened.
use crate::function_tool::FunctionCallError;
use crate::tools::context::{FunctionToolOutput, ToolInvocation, ToolPayload, boxed_tool_output};
use crate::tools::registry::{CoreToolRuntime, ToolExecutor};
use codex_history::ResponseItemEnvelope;
use codex_protocol::models::{FunctionCallOutputBody, FunctionCallOutputPayload, ResponseItem};
use codex_tools::{JsonSchema, ResponsesApiTool, ToolName, ToolSpec};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};

const NAME: &str = "edit_history";
const ACCEPTED: &str = "History edit accepted.";
const GUIDANCE: &str = "Manage prior tool results in your working context. After extracting a finding from a long log or finishing a subtask, consider replacing obsolete output with the facts, paths, and unresolved errors you still need. Call with {} to list result IDs. Supply call_id and a short replacement; use an empty string to discard the result body. The next model request uses the edited result. The original transcript is retained.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    call_id: Option<String>,
    replacement: Option<String>,
}

fn result(item: &ResponseItem) -> Option<(&str, &FunctionCallOutputPayload)> {
    match item {
        ResponseItem::FunctionCallOutput {
            call_id: Some(call_id),
            output,
            ..
        }
        | ResponseItem::CustomToolCallOutput {
            call_id, output, ..
        } => Some((call_id, output)),
        _ => None,
    }
}

// Match an accepted edit to its native call. A string printed by a shell or a
// failed attempt must never be interpreted as an edit.
pub(crate) fn project(items: &mut [ResponseItemEnvelope]) {
    let mut pending = HashMap::new();
    let mut positions = HashMap::new();
    let mut replacements = BTreeMap::new();
    for (i, envelope) in items.iter().enumerate() {
        match &envelope.item {
            ResponseItem::FunctionCall {
                namespace,
                name,
                call_id,
                arguments,
                ..
            } if name == NAME && namespace.as_deref().is_none_or(|ns| ns == "functions") => {
                if let Ok(Args {
                    call_id: Some(target),
                    replacement: Some(text),
                }) = serde_json::from_str(arguments)
                    && let Some(&position) = positions.get(target.as_str())
                {
                    pending.insert(call_id.as_str(), (position, text));
                }
            }
            item => {
                if let Some((id, output)) = result(item) {
                    if let Some((position, text)) = pending.remove(id)
                        && output.body.to_text().as_deref() == Some(ACCEPTED)
                    {
                        replacements.insert(position, text);
                    }
                    positions.insert(id, i);
                }
            }
        }
    }
    for (position, text) in replacements {
        if let ResponseItem::FunctionCallOutput { output, .. }
        | ResponseItem::CustomToolCallOutput { output, .. } = &mut items[position].item
        {
            output.body = FunctionCallOutputBody::Text(text);
        }
    }
}

fn list_results(mut items: Vec<ResponseItemEnvelope>) -> String {
    project(&mut items);
    let names: HashMap<_, _> = items
        .iter()
        .filter_map(|e| match &e.item {
            ResponseItem::FunctionCall { call_id, name, .. }
            | ResponseItem::CustomToolCall { call_id, name, .. } => {
                Some((call_id.as_str(), name.as_str()))
            }
            _ => None,
        })
        .collect();
    let rows: Vec<_> = items
        .iter()
        .filter_map(|e| result(&e.item))
        .map(|(id, output)| {
            let name = names.get(id).copied().unwrap_or("tool");
            let size = match &output.body {
                FunctionCallOutputBody::Text(text) => {
                    format!("{} bytes", text.len())
                }
                FunctionCallOutputBody::ContentItems(parts) => {
                    format!("{} content parts", parts.len())
                }
            };
            format!("{id}  {name}  {size}")
        })
        .collect();
    if rows.is_empty() {
        "No completed tool results.".into()
    } else {
        rows.join("\n")
    }
}

pub(crate) struct EditHistoryHandler;

impl ToolExecutor<ToolInvocation> for EditHistoryHandler {
    fn tool_name(&self) -> ToolName {
        ToolName::plain(NAME)
    }

    fn spec(&self) -> ToolSpec {
        let properties = BTreeMap::from([
            (
                "call_id".into(),
                JsonSchema::string(Some("Prior tool result ID.".into())),
            ),
            (
                "replacement".into(),
                JsonSchema::string(Some("Text to retain in model context.".into())),
            ),
        ]);
        ToolSpec::Function(ResponsesApiTool {
            name: NAME.into(),
            description: GUIDANCE.into(),
            strict: false,
            defer_loading: None,
            parameters: JsonSchema::object(properties, None, Some(false.into())),
            output_schema: None,
        })
    }

    fn handle(&self, invocation: ToolInvocation) -> codex_tools::ToolExecutorFuture<'_> {
        Box::pin(async move {
            let ToolPayload::Function { arguments } = invocation.payload else {
                return Err(FunctionCallError::RespondToModel(
                    "Expected a function call.".into(),
                ));
            };
            let args: Args = serde_json::from_str(&arguments)
                .map_err(|e| FunctionCallError::RespondToModel(e.to_string()))?;
            let history = invocation.session.clone_history().await;
            let reply =
                match (args.call_id, args.replacement) {
                    (None, None) => list_results(history.into_annotated_items()),
                    (Some(id), Some(_))
                        if history
                            .raw_items()
                            .filter_map(result)
                            .any(|(prior, _)| prior == id) =>
                    {
                        ACCEPTED.into()
                    }
                    _ => return Err(FunctionCallError::RespondToModel(
                        "Use {} to list results, or supply an existing call_id and replacement."
                            .into(),
                    )),
                };
            Ok(boxed_tool_output(FunctionToolOutput::from_text(
                reply,
                Some(true),
            )))
        })
    }
}

impl CoreToolRuntime for EditHistoryHandler {}
