import type { MediaCandidate } from './types';

export type JobState = 'queued' | 'downloading' | 'merging' | 'saving' | 'done' | 'failed' | 'canceled';

export const ACTIVE_STATES: ReadonlySet<JobState> = new Set(['queued', 'downloading', 'merging', 'saving']);

/** One download, as the side panel shows it. */
export interface Job {
  id: string;
  createdAt: number;
  /** What was detected; used for retries and the sidecar. */
  candidate: MediaCandidate;
  renditionId?: string;
  renditionLabel?: string;
  /** A fragmented single file, rewritten by the engine as a standard MP4. */
  remux?: boolean;
  filename: string;
  state: JobState;
  /** 0..1 while downloading. */
  progress?: number;
  /** Bytes fetched so far, or the file size once saved. */
  bytes?: number;
  error?: string;
  downloadId?: number;
  /** Filled from the download plan, for the sidecar. */
  duration?: number;
  width?: number;
  height?: number;
  /** Codecs of the saved file ("H.264", "AAC"), for streams. */
  videoCodec?: string;
  audioCodec?: string;
  /** Set when QuickTime may not play the saved file. */
  playbackWarning?: string;
}

export const MAX_JOBS_KEPT = 100;

/** Whether the job runs in the offscreen engine (streams and remuxed files) or goes straight to chrome.downloads. */
export function usesEngine(job: Job): boolean {
  return job.remux === true || job.candidate.kind !== 'progressive';
}
