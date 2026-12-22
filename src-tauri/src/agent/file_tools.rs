//! File read/upload wire DTOs and descriptors. Content writes remain outputs.
use super::models::ObjectRef;
#[cfg(test)]
use super::tools::{array, integer, nullable, object, object_ref_schema, text, ReadToolDescription};
use serde::{Deserialize, Serialize};
#[cfg(test)]
use serde_json::{json, Value};
#[cfg(test)]
const SAFE_INTEGER: u64 = 9_007_199_254_740_991;
#[cfg(test)]
const CONTENT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FileSourceReadInput {
    pub object: ObjectRef,
    pub version_number: u32,
    pub expected_content_hash: Option<String>,
    #[schemars(length(max = 2048))]
    pub cursor: Option<String>,
    #[schemars(range(min = 1, max = 24000))]
    pub budget_chars: Option<usize>,
}
#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FileVersionsListInput {
    pub object: ObjectRef,
    pub cursor: Option<u32>,
    #[schemars(range(min = 1, max = 100))]
    pub limit: Option<u16>,
}
#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FileVersionsGetInput {
    pub object: ObjectRef,
    pub version_id: String,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileVersionMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    pub display_name: Option<String>,
    pub is_important: bool,
    pub metadata_revision: i64,
    pub id: String,
    pub version_number: u32,
    pub name: String,
    pub created_at: String,
    pub content_hash: Option<String>,
    pub is_current: bool,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileVersionsPage {
    pub object: ObjectRef,
    pub current_version_number: u32,
    pub current_content_hash: Option<String>,
    pub versions: Vec<FileVersionMetadata>,
    pub next_cursor: Option<u32>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FileVersionResult {
    pub object: ObjectRef,
    pub current_version_number: u32,
    pub current_content_hash: Option<String>,
    pub version: FileVersionMetadata,
}
#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FileContentChunkInput {
    #[schemars(length(min = 32, max = 32))]
    pub staged_content_id: String,
    #[schemars(range(max = 104857600))]
    pub offset: u64,
    #[schemars(length(min = 4, max = 1398104))]
    pub data_base64: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FileContentIdInput {
    #[schemars(length(min = 32, max = 32))]
    pub staged_content_id: String,
}
#[cfg(test)]
pub(super) fn file_ref_schema() -> Value {
    let mut value = object_ref_schema();
    value["properties"]["kind"] = json!({"type":"string","maxLength":4,"const":"file"});
    value
}
#[cfg(test)]
fn content_hash() -> Value {
    json!({"type":"string","minLength":71,"maxLength":71,"pattern":"^sha256:[0-9a-f]{64}$"})
}
#[cfg(test)]
fn stage_id() -> Value {
    json!({"type":"string","minLength":32,"maxLength":32,"pattern":"^[0-9a-f]{32}$"})
}
#[cfg(test)]
fn version_id() -> Value {
    json!({"type":"string","minLength":1,"maxLength":19,"pattern":"^[1-9][0-9]*$"})
}
#[cfg(test)]
fn file_reference() -> Value {
    json!({"$ref":"#/$defs/FileObjectRef"})
}
#[cfg(test)]
pub(super) fn file_intent_schemas() -> Vec<Value> {
    let mut old_text = text(1024 * 1024);
    old_text["minLength"] = json!(1);
    let edit = object(
        json!({"oldText":old_text,"newText":text(1024*1024),"occurrence":nullable(integer(u32::MAX.into()))}),
        &["oldText", "newText"],
    );
    let mut edits = array(edit, 100);
    edits["minItems"] = json!(1);
    let baseline = || json!({"object":file_reference(),"expectedVersionNumber":integer(u32::MAX.into()),"expectedContentHash":content_hash()});
    let mut edited = baseline();
    edited["edits"] = edits;
    edited["appendText"] = json!({"type":"null"});
    let edited = object(
        edited,
        &[
            "object",
            "expectedVersionNumber",
            "expectedContentHash",
            "edits",
        ],
    );
    let mut appended = baseline();
    appended["edits"] = json!({"type":"null"});
    appended["appendText"] = text(1024 * 1024);
    let appended = object(
        appended,
        &[
            "object",
            "expectedVersionNumber",
            "expectedContentHash",
            "appendText",
        ],
    );
    vec![
        object(
            json!({"intent":{"type":"string","maxLength":32,"const":"file_create"},"projectId":nullable(integer(SAFE_INTEGER)),"safeName":text(255),"utf8Content":text(CONTENT_BYTES)}),
            &["intent", "projectId", "safeName", "utf8Content"],
        ),
        object(
            json!({"intent":{"type":"string","maxLength":32,"const":"file_update"},"target":file_reference(),"expectedVersion":integer(u32::MAX.into()),"expectedHash":content_hash(),"stagedContentId":stage_id()}),
            &[
                "intent",
                "target",
                "expectedVersion",
                "expectedHash",
                "stagedContentId",
            ],
        ),
        object(
            json!({"intent":{"type":"string","maxLength":32,"const":"file_patch"},"patch":{"oneOf":[edited,appended]}}),
            &["intent", "patch"],
        ),
        object(
            json!({"intent":{"type":"string","maxLength":32,"const":"file_restore"},"restore":object(json!({"object":file_reference(),"versionId":version_id(),"expectedVersionNumber":integer(u32::MAX.into()),"expectedContentHash":content_hash()}), &["object", "versionId", "expectedVersionNumber", "expectedContentHash"])}),
            &["intent", "restore"],
        ),
    ]
}
#[cfg(test)]
pub(super) fn file_schema_definitions() -> Value {
    json!({"FileObjectRef":file_ref_schema()})
}
#[cfg(test)]
pub(crate) fn file_tool_descriptions() -> Vec<ReadToolDescription> {
    let tool = |method: &'static str, description: &'static str, parameters| ReadToolDescription {
        name: format!("mind_{}", method.replace('.', "_")),
        method,
        description,
        parameters,
    };
    vec![
        tool("file.source.read", "Read raw UTF-8 md/txt/html/htm bytes from one explicit registered File version. Preserve scripts, BOM and newlines. Pages bind to the same version/hash; this is source code, not extracted index text.", object(json!({"object":file_ref_schema(),"versionNumber":integer(u32::MAX.into()),"expectedContentHash":nullable(content_hash()),"cursor":nullable(text(2048)),"budgetChars":nullable(integer(24000))}), &["object", "versionNumber"])),
        tool("file.versions.list", "List authorized retained File version metadata, including registered or unknown hashes, without reading paths or source bytes. Follow nextCursor for older versions.", object(json!({"object":file_ref_schema(),"cursor":nullable(integer(u32::MAX.into())),"limit":nullable(integer(100))}), &["object"])),
        tool("file.versions.get", "Read metadata for one retained File version ID. Use its versionNumber and known contentHash with file.source.read for exact historical text.", object(json!({"object":file_ref_schema(),"versionId":version_id()}), &["object", "versionId"])),
        tool("file.content.begin", "Stage bounded File bytes against an existing baseline or explicit createTarget. This does not create a File or version.", json!({"type":"object","anyOf":[object(json!({"object":file_ref_schema(),"expectedVersionNumber":integer(u32::MAX.into()),"expectedContentHash":content_hash(),"length":{"type":"integer","minimum":0,"maximum":104857600},"contentHash":content_hash()}), &["object", "expectedVersionNumber", "expectedContentHash", "length", "contentHash"]), object(json!({"createTarget":object(json!({"workspaceId":text(128),"projectId":nullable(integer(SAFE_INTEGER)),"safeName":text(255)}), &["workspaceId","safeName"]),"length":{"type":"integer","minimum":0,"maximum":104857600},"contentHash":content_hash()}), &["createTarget","length","contentHash"])]})),
        tool("file.content.chunk", "Append one base64-encoded chunk of at most 1 MiB at the exact received byte offset to a server-owned content ticket. This does not save a File version.", object(json!({"stagedContentId":stage_id(),"offset":{"type":"integer","minimum":0,"maximum":104857600},"dataBase64":{"type":"string","minLength":4,"maxLength":1398104,"pattern":"^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$"}}), &["stagedContentId", "offset", "dataBase64"])),
        tool("file.content.complete", "Verify the staged content length and full hash, making its ticket ready for output.stage file_update. Completion does not commit source changes.", object(json!({"stagedContentId":stage_id()}), &["stagedContentId"])),
        tool("file.content.status", "Read the authorized upload ticket's actual received byte length, readiness and consumption state.", object(json!({"stagedContentId":stage_id()}), &["stagedContentId"])),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn file_stage_intents_round_trip_native_dtos() {
        use crate::agent::outputs::OutputIntent;
        let target = json!({"workspaceId":"workspace","scope":{"kind":"project","projectId":1},"kind":"file","id":"1"});
        let hash = format!("sha256:{}", "a".repeat(64));
        let inputs = vec![
            json!({"intent":"file_create","projectId":1,"safeName":"source.html","utf8Content":"<script>source()</script>\r\n"}),
            json!({"intent":"file_update","target":target,"expectedVersion":1,"expectedHash":hash,"stagedContentId":"b".repeat(32)}),
            json!({"intent":"file_patch","patch":{"object":target,"expectedVersionNumber":1,"expectedContentHash":hash,"edits":[{"oldText":"source","newText":"changed","occurrence":null}],"appendText":null}}),
            json!({"intent":"file_patch","patch":{"object":target,"expectedVersionNumber":1,"expectedContentHash":hash,"edits":null,"appendText":"\r\nappended"}}),
            json!({"intent":"file_restore","restore":{"object":target,"versionId":"2","expectedVersionNumber":1,"expectedContentHash":hash}}),
        ];
        for input in inputs {
            let native: OutputIntent = serde_json::from_value(input.clone()).unwrap();
            assert_eq!(serde_json::to_value(native).unwrap(), input);
        }
    }
}
