/**
 * ATIF-v1.8 types, plus the optional producer-neutral `extra.atif_tools` extension.
 * Optional fields are omitted when absent. `extra` stays an open object so
 * any ATIF producer remains valid.
 */

export type JsonValue = null | string | number | boolean | JsonValue[] | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export type StepSource = "system" | "user" | "agent";

export interface ImageSource {
  media_type: string;
  path: string;
}

export interface AudioSource {
  media_type: string;
  path: string;
  duration_sec?: number;
}

export interface TextContentPart {
  type: "text";
  text: string;
}

export interface ImageContentPart {
  type: "image";
  source: ImageSource;
}

export interface AudioContentPart {
  type: "audio";
  source: AudioSource;
}

export type ContentPart = TextContentPart | ImageContentPart | AudioContentPart;

export type MessageContent = string | ContentPart[];

export interface ToolCall {
  tool_call_id: string;
  function_name: string;
  arguments: JsonObject;
  extra?: JsonObject;
}

export interface SubagentTrajectoryRef {
  trajectory_id?: string;
  trajectory_path?: string;
  session_id?: string;
  extra?: JsonObject;
}

export interface ObservationResult {
  source_call_id?: string;
  content?: MessageContent | null;
  subagent_trajectory_ref?: SubagentTrajectoryRef[];
  extra?: JsonObject;
}

export interface Observation {
  results: ObservationResult[];
}

export interface Metrics {
  prompt_tokens?: number;
  completion_tokens?: number;
  cached_tokens?: number;
  cost_usd?: number;
  prompt_token_ids?: number[];
  completion_token_ids?: number[];
  logprobs?: number[];
  extra?: JsonObject;
}

export interface FinalMetrics {
  total_prompt_tokens?: number;
  total_completion_tokens?: number;
  total_cached_tokens?: number;
  total_cost_usd?: number;
  total_steps?: number;
  extra?: JsonObject;
}

export interface Agent {
  name: string;
  version: string;
  model_name?: string;
  tool_definitions?: JsonObject[];
  extra?: JsonObject;
}

export interface Step {
  step_id: number;
  timestamp?: string;
  source: StepSource;
  message: MessageContent;
  model_name?: string;
  reasoning_effort?: string | number;
  reasoning_content?: string;
  tool_calls?: ToolCall[];
  observation?: Observation;
  metrics?: Metrics;
  extra?: JsonObject;
  llm_call_count?: number;
  is_copied_context?: boolean;
}

export interface Trajectory {
  schema_version: "ATIF-v1.8";
  session_id?: string;
  trajectory_id?: string;
  agent: Agent;
  steps: Step[];
  notes?: string;
  final_metrics?: FinalMetrics;
  continued_trajectory_ref?: string;
  extra?: JsonObject;
  subagent_trajectories?: Trajectory[];
}

/** Producer-neutral session metadata stored on `Trajectory.extra.atif_tools`. */
export interface AtifToolsTrajectoryExtra {
  title?: string;
  workspace?: string;
  deeplink?: string;
  parent_trajectory_id?: string;
}

/**
 * Producer-neutral step metadata stored on `Step.extra.atif_tools`.
 * `selection` holds a quoted excerpt that motivated the step or child trajectory.
 * `preceded_by_tool` is true when a tool call ran after the previous visible agent message in the
 * same user turn and before this agent step closed.
 * `visualizations` lists embedded visualization `src` paths present in `message`.
 */
export interface AtifToolsStepExtra {
  selection?: string;
  preceded_by_tool?: boolean;
  visualizations?: string[];
}
