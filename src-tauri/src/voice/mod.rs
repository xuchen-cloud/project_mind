//! Platform-independent contracts for Voice Record capture.
mod session;
pub use session::*;
pub mod capture;
pub mod commands;
pub mod contracts;
pub mod diarization;
pub mod diarization_install;
pub mod diarization_model;
pub mod diarization_worker;
pub mod live_local;
pub mod live_paraformer;
pub mod local_asr;
pub mod model_package;
pub mod paraformer;
pub mod processing;
pub mod recognition;
pub mod runtime;
pub mod storage;
pub mod transcript_assembly;

pub mod activity;
pub mod fsmn;

pub(crate) mod recovery;

pub(crate) mod supervision;

pub mod diarization_process;

pub(crate) mod diarization_parent;

pub(crate) mod shutdown;

pub mod asr_process;
