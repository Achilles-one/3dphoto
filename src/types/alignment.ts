export const ALIGNMENT_WORKER_RUNTIME_VERSION = 'opencv-5.0.0-csp-v2' as const;

export type AutoAlignmentFailureReason =
  | 'insufficient-features'
  | 'insufficient-matches'
  | 'vertical-inconsistency'
  | 'subject-ambiguity'
  | 'offset-out-of-range'
  | 'validation-failed'
  | 'runtime-failure'
  | 'timeout'
  | 'canceled';

export interface AlignmentMatch {
  leftX: number;
  leftY: number;
  rightX: number;
  rightY: number;
  distance: number;
}

export interface AutoAlignmentSuccess {
  ok: true;
  alignmentX: number;
  alignmentY: number;
  confidence: number;
  correction?: { a: number; b: number };
}

export interface AutoAlignmentFailure {
  ok: false;
  reason: AutoAlignmentFailureReason;
}

export type AutoAlignmentResult = AutoAlignmentSuccess | AutoAlignmentFailure;

export interface AlignmentWorkerRequest {
  runtimeVersion: typeof ALIGNMENT_WORKER_RUNTIME_VERSION;
  left: ImageData;
  right: ImageData;
  maxOffsetX: number;
  maxOffsetY: number;
  handheld?: boolean;
}

export type AlignmentWorkerResponse = AutoAlignmentResult;
