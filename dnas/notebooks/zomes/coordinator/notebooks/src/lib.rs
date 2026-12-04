//! Batch reads for the Notebooks UI.
//!
//! The syn zome answers one question per call: the workspaces of one
//! document, the tips of one workspace, one commit. A list of thousands of
//! notes needs those answers for every note, and each zome call is a signed
//! round trip. These functions answer for many notes in one call. They only
//! read, and only from the local database, so they never wait on the network:
//! gossip keeps the local copy current.

use hc_zome_syn_integrity::*;
use hdk::prelude::*;

/// Mirrors the syn coordinator's private `tag_path`.
fn tag_path(tag: &str) -> Path {
    Path::from(format!("document_tags.{}", tag))
}

/// Mirrors the syn coordinator's tag on DocumentToWorkspaces links.
#[derive(Serialize, Deserialize, Debug)]
pub struct DocumentToWorkspaceTag {
    workspace_name: String,
}

fn local_links(base: impl Into<AnyLinkableHash>, link_type: LinkTypes) -> ExternResult<Vec<Link>> {
    get_links(LinkQuery::try_new(base, link_type)?, GetStrategy::Local)
}

/// One WorkspaceToTip link. The caller prunes superseded tips with
/// `previous`, as the syn store does.
#[derive(Serialize, Deserialize, Debug)]
pub struct TipHead {
    pub commit_hash: ActionHash,
    pub previous: Vec<ActionHash>,
    pub timestamp: Timestamp,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct WorkspaceHead {
    pub workspace_hash: EntryHash,
    pub name: String,
    pub tips: Vec<TipHead>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct NoteHead {
    pub document_hash: EntryHash,
    /// The syn tag the document was found under.
    pub tag: String,
    pub tagged_at: Timestamp,
    pub workspaces: Vec<WorkspaceHead>,
}

fn workspace_heads(document_hash: &EntryHash) -> ExternResult<Vec<WorkspaceHead>> {
    let mut workspaces = Vec::new();
    for link in local_links(document_hash.clone(), LinkTypes::DocumentToWorkspaces)? {
        let Some(workspace_hash) = link.target.into_entry_hash() else {
            continue;
        };
        let name = ExternIO::from(link.tag.into_inner())
            .decode::<DocumentToWorkspaceTag>()
            .map(|t| t.workspace_name)
            .unwrap_or_default();

        let mut tips = Vec::new();
        for tip in local_links(workspace_hash.clone(), LinkTypes::WorkspaceToTip)? {
            let Some(commit_hash) = tip.target.into_action_hash() else {
                continue;
            };
            let previous = ExternIO::from(tip.tag.into_inner())
                .decode::<PreviousCommitsTag>()
                .map(|t| t.0)
                .unwrap_or_default();
            tips.push(TipHead {
                commit_hash,
                previous,
                timestamp: tip.timestamp,
            });
        }
        workspaces.push(WorkspaceHead {
            workspace_hash,
            name,
            tips,
        });
    }
    Ok(workspaces)
}

/// Every document under each of `tags`, with its workspaces and their tips.
/// This is all the list needs to know which notes exist and which changed.
#[hdk_extern]
pub fn list_note_heads(tags: Vec<String>) -> ExternResult<Vec<NoteHead>> {
    let mut heads = Vec::new();
    for tag in tags {
        for link in local_links(tag_path(&tag).path_entry_hash()?, LinkTypes::TagToDocument)? {
            let Some(document_hash) = link.target.into_entry_hash() else {
                continue;
            };
            heads.push(NoteHead {
                workspaces: workspace_heads(&document_hash)?,
                document_hash,
                tag: tag.clone(),
                tagged_at: link.timestamp,
            });
        }
    }
    Ok(heads)
}

/// The parts of a Document record that never change, without its initial
/// state (which can be large and is fetched by `get_note_states` if needed).
#[derive(Serialize, Deserialize, Debug)]
pub struct NoteDocument {
    pub document_hash: EntryHash,
    pub author: AgentPubKey,
    pub created: Timestamp,
    pub meta: Option<SerializedBytes>,
}

/// Documents not held locally yet are left out; the caller asks again later.
#[hdk_extern]
pub fn get_note_documents(document_hashes: Vec<EntryHash>) -> ExternResult<Vec<NoteDocument>> {
    let mut documents = Vec::new();
    for document_hash in document_hashes {
        let Some(record) = get(document_hash.clone(), GetOptions::local())? else {
            continue;
        };
        let Ok(Some(document)) = record.entry().to_app_option::<Document>() else {
            continue;
        };
        documents.push(NoteDocument {
            document_hash,
            author: record.action().author().clone(),
            created: record.action().timestamp(),
            meta: document.meta,
        });
    }
    Ok(documents)
}

#[derive(Serialize, Deserialize, Debug)]
pub struct NoteStateRequest {
    pub document_hash: EntryHash,
    /// The tip to resolve; None asks for the document's initial state.
    pub tip: Option<ActionHash>,
}

/// What it takes to rebuild a note's state: a base and the deltas on top.
#[derive(Serialize, Deserialize, Debug)]
pub struct NoteState {
    pub document_hash: EntryHash,
    pub tip: Option<ActionHash>,
    /// True when `base` is the document's initial state (msgpack-wrapped by
    /// the creator), false when it is a snapshot commit's `Automerge.save()`.
    pub base_is_initial: bool,
    pub base: SerializedBytes,
    /// Delta commits after the base, oldest first.
    pub deltas: Vec<SerializedBytes>,
}

/// Far above any snapshot cadence a healthy producer uses; stops a corrupt
/// or cyclic chain.
const MAX_DELTA_CHAIN_LENGTH: usize = 1000;

fn resolve_state(request: &NoteStateRequest) -> ExternResult<Option<NoteState>> {
    let Some(tip) = request.tip.clone() else {
        let Some(record) = get(request.document_hash.clone(), GetOptions::local())? else {
            return Ok(None);
        };
        let Ok(Some(document)) = record.entry().to_app_option::<Document>() else {
            return Ok(None);
        };
        return Ok(Some(NoteState {
            document_hash: request.document_hash.clone(),
            tip: None,
            base_is_initial: true,
            base: document.initial_state,
            deltas: vec![],
        }));
    };

    let mut deltas = Vec::new();
    let mut current = tip.clone();
    loop {
        if deltas.len() > MAX_DELTA_CHAIN_LENGTH {
            return Ok(None);
        }
        let Some(record) = get(current, GetOptions::local())? else {
            return Ok(None);
        };
        let Ok(Some(commit)) = record.entry().to_app_option::<Commit>() else {
            return Ok(None);
        };
        match commit.state {
            CommitState::Snapshot { data } => {
                deltas.reverse();
                return Ok(Some(NoteState {
                    document_hash: request.document_hash.clone(),
                    tip: Some(tip),
                    base_is_initial: false,
                    base: data,
                    deltas,
                }));
            }
            CommitState::Delta { data, .. } => {
                deltas.push(data);
                // Delta commits sit on a linear tip, so any parent works.
                let Some(parent) = commit.previous_commit_hashes.first().cloned() else {
                    return Ok(None);
                };
                current = parent;
            }
        }
    }
}

/// The state material for each request. A note whose commits are not all
/// held locally yet is left out; the caller asks again on its next refresh.
#[hdk_extern]
pub fn get_note_states(requests: Vec<NoteStateRequest>) -> ExternResult<Vec<NoteState>> {
    let mut states = Vec::new();
    for request in &requests {
        if let Some(state) = resolve_state(request)? {
            states.push(state);
        }
    }
    Ok(states)
}
