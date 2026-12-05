const TRAJECTORY_KEYS = [
  "schema_version",
  "session_id",
  "trajectory_id",
  "agent",
  "steps",
  "notes",
  "final_metrics",
  "continued_trajectory_ref",
  "extra",
  "subagent_trajectories",
] as const;

const AGENT_KEYS = ["name", "version", "model_name", "tool_definitions", "extra"] as const;

const STEP_KEYS = [
  "step_id",
  "timestamp",
  "source",
  "model_name",
  "reasoning_effort",
  "message",
  "reasoning_content",
  "tool_calls",
  "observation",
  "metrics",
  "extra",
  "llm_call_count",
  "is_copied_context",
] as const;

const TOOL_CALL_KEYS = ["tool_call_id", "function_name", "arguments", "extra"] as const;

const OBSERVATION_KEYS = ["results"] as const;

const OBSERVATION_RESULT_KEYS = [
  "source_call_id",
  "content",
  "subagent_trajectory_ref",
  "extra",
] as const;

const SUBAGENT_REF_KEYS = ["trajectory_id", "trajectory_path", "session_id", "extra"] as const;

const METRICS_KEYS = [
  "prompt_tokens",
  "completion_tokens",
  "cached_tokens",
  "cost_usd",
  "prompt_token_ids",
  "completion_token_ids",
  "logprobs",
  "extra",
] as const;

const FINAL_METRICS_KEYS = [
  "total_prompt_tokens",
  "total_completion_tokens",
  "total_cached_tokens",
  "total_cost_usd",
  "total_steps",
  "extra",
] as const;

const AGENT_ONLY_FIELDS = [
  "model_name",
  "reasoning_effort",
  "reasoning_content",
  "tool_calls",
  "metrics",
] as const;

const IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

const AUDIO_MIME = new Set([
  "audio/wav",
  "audio/mpeg",
  "audio/mp4",
  "audio/aac",
  "audio/ogg",
  "audio/flac",
  "audio/webm",
  "audio/aiff",
  "audio/mp3",
  "audio/mpga",
  "audio/x-mpeg",
  "audio/x-wav",
  "audio/wave",
  "audio/vnd.wave",
  "audio/x-m4a",
  "audio/m4a",
  "audio/x-aac",
  "audio/x-flac",
  "audio/x-aiff",
]);

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Structural and semantic checks for an ATIF-v1.8 document.
 * Returns every problem found. An empty array means the value is valid.
 */
export function validateTrajectory(value: unknown): string[] {
  const errors: string[] = [];
  validateTrajectoryAt(value, "trajectory", errors);
  return errors;
}

function validateTrajectoryAt(value: unknown, path: string, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  rejectUnknown(value, TRAJECTORY_KEYS, path, errors);

  if (value["schema_version"] !== "ATIF-v1.8") {
    errors.push(`${path}.schema_version: expected "ATIF-v1.8"`);
  }
  optionalString(value, "session_id", path, errors);
  optionalString(value, "trajectory_id", path, errors);
  optionalString(value, "notes", path, errors);
  optionalString(value, "continued_trajectory_ref", path, errors);
  optionalPlainObject(value, "extra", path, errors);

  if (!isPlainObject(value["agent"])) {
    errors.push(`${path}.agent: expected an object`);
  } else {
    validateAgent(value["agent"], `${path}.agent`, errors);
  }

  const steps = value["steps"];
  if (!Array.isArray(steps) || steps.length < 1) {
    errors.push(`${path}.steps: expected a non-empty array`);
  } else {
    steps.forEach((step, index) => {
      validateStep(step, `${path}.steps[${index}]`, errors, index + 1);
    });
  }

  if (value["final_metrics"] !== undefined) {
    validateFinalMetrics(value["final_metrics"], `${path}.final_metrics`, errors);
  }

  const subs = value["subagent_trajectories"];
  if (subs !== undefined) {
    if (!Array.isArray(subs)) {
      errors.push(`${path}.subagent_trajectories: expected an array`);
    } else {
      const seen = new Set<string>();
      subs.forEach((sub, index) => {
        const subPath = `${path}.subagent_trajectories[${index}]`;
        validateTrajectoryAt(sub, subPath, errors);
        if (isPlainObject(sub)) {
          const id = sub["trajectory_id"];
          if (typeof id !== "string" || id.length === 0) {
            errors.push(`${subPath}.trajectory_id: required on an embedded subagent`);
          } else if (seen.has(id)) {
            errors.push(`${subPath}.trajectory_id: duplicate ${JSON.stringify(id)}`);
          } else {
            seen.add(id);
          }
        }
      });
    }
  }

}

function validateAgent(value: Record<string, unknown>, path: string, errors: string[]): void {
  rejectUnknown(value, AGENT_KEYS, path, errors);
  requireString(value, "name", path, errors);
  requireString(value, "version", path, errors);
  optionalString(value, "model_name", path, errors);
  optionalPlainObject(value, "extra", path, errors);
  if (value["tool_definitions"] !== undefined) {
    if (!Array.isArray(value["tool_definitions"]) || value["tool_definitions"].some((item) => !isPlainObject(item))) {
      errors.push(`${path}.tool_definitions: expected an array of objects`);
    }
  }
}

function validateStep(
  value: unknown,
  path: string,
  errors: string[],
  expectedId: number,
): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  rejectUnknown(value, STEP_KEYS, path, errors);

  if (value["step_id"] !== expectedId) {
    errors.push(`${path}.step_id: expected ${expectedId}, got ${JSON.stringify(value["step_id"])}`);
  }

  const source = value["source"];
  if (source !== "system" && source !== "user" && source !== "agent") {
    errors.push(`${path}.source: expected "system", "user", or "agent"`);
  }

  if (value["timestamp"] !== undefined && !isIsoTimestamp(value["timestamp"])) {
    errors.push(`${path}.timestamp: expected an ISO 8601 string`);
  }

  validateMessage(value["message"], `${path}.message`, errors, true);
  optionalString(value, "model_name", path, errors);
  optionalString(value, "reasoning_content", path, errors);
  optionalPlainObject(value, "extra", path, errors);

  if (value["reasoning_effort"] !== undefined) {
    const effort = value["reasoning_effort"];
    if (typeof effort !== "string" && typeof effort !== "number") {
      errors.push(`${path}.reasoning_effort: expected a string or number`);
    }
  }

  if (value["is_copied_context"] !== undefined && typeof value["is_copied_context"] !== "boolean") {
    errors.push(`${path}.is_copied_context: expected a boolean`);
  }

  if (value["llm_call_count"] !== undefined && !isNonNegativeInteger(value["llm_call_count"])) {
    errors.push(`${path}.llm_call_count: expected an integer >= 0`);
  }

  if (source !== "agent") {
    for (const field of AGENT_ONLY_FIELDS) {
      if (value[field] !== undefined) {
        errors.push(`${path}.${field}: only allowed when source is "agent"`);
      }
    }
  }

  if (source === "agent" && value["llm_call_count"] === 0) {
    if (value["metrics"] !== undefined) {
      errors.push(`${path}.metrics: must be absent when llm_call_count is 0`);
    }
    if (value["reasoning_content"] !== undefined) {
      errors.push(`${path}.reasoning_content: must be absent when llm_call_count is 0`);
    }
  }

  if (value["tool_calls"] !== undefined) {
    validateToolCalls(value["tool_calls"], `${path}.tool_calls`, errors);
  }
  if (value["observation"] !== undefined) {
    validateObservation(value["observation"], `${path}.observation`, errors, toolCallIds(value["tool_calls"]));
  }
  if (value["metrics"] !== undefined) {
    validateMetrics(value["metrics"], `${path}.metrics`, errors);
  }
}

function validateToolCalls(value: unknown, path: string, errors: string[]): void {
  if (!Array.isArray(value)) {
    errors.push(`${path}: expected an array`);
    return;
  }
  value.forEach((call, index) => {
    const callPath = `${path}[${index}]`;
    if (!isPlainObject(call)) {
      errors.push(`${callPath}: expected an object`);
      return;
    }
    rejectUnknown(call, TOOL_CALL_KEYS, callPath, errors);
    requireString(call, "tool_call_id", callPath, errors);
    requireString(call, "function_name", callPath, errors);
    if (!isPlainObject(call["arguments"])) {
      errors.push(`${callPath}.arguments: expected an object`);
    }
    optionalPlainObject(call, "extra", callPath, errors);
  });
}

function validateObservation(
  value: unknown,
  path: string,
  errors: string[],
  knownCallIds: Set<string>,
): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  rejectUnknown(value, OBSERVATION_KEYS, path, errors);
  if (!Array.isArray(value["results"])) {
    errors.push(`${path}.results: expected an array`);
    return;
  }
  value["results"].forEach((result, index) => {
    const resultPath = `${path}.results[${index}]`;
    if (!isPlainObject(result)) {
      errors.push(`${resultPath}: expected an object`);
      return;
    }
    rejectUnknown(result, OBSERVATION_RESULT_KEYS, resultPath, errors);
    const sourceCallId = result["source_call_id"];
    if (sourceCallId !== undefined && sourceCallId !== null && typeof sourceCallId !== "string") {
      errors.push(`${resultPath}.source_call_id: expected a string`);
    } else if (typeof sourceCallId === "string" && !knownCallIds.has(sourceCallId)) {
      errors.push(
        `${resultPath}.source_call_id: ${JSON.stringify(sourceCallId)} does not match a tool_call_id on this step`,
      );
    }
    if (result["content"] !== undefined && result["content"] !== null) {
      validateMessage(result["content"], `${resultPath}.content`, errors, false);
    }
    optionalPlainObject(result, "extra", resultPath, errors);
    if (result["subagent_trajectory_ref"] !== undefined) {
      validateSubagentRefs(result["subagent_trajectory_ref"], `${resultPath}.subagent_trajectory_ref`, errors);
    }
  });
}

function validateSubagentRefs(value: unknown, path: string, errors: string[]): void {
  if (!Array.isArray(value)) {
    errors.push(`${path}: expected an array`);
    return;
  }
  value.forEach((ref, index) => {
    const refPath = `${path}[${index}]`;
    if (!isPlainObject(ref)) {
      errors.push(`${refPath}: expected an object`);
      return;
    }
    rejectUnknown(ref, SUBAGENT_REF_KEYS, refPath, errors);
    optionalString(ref, "trajectory_id", refPath, errors);
    optionalString(ref, "trajectory_path", refPath, errors);
    optionalString(ref, "session_id", refPath, errors);
    optionalPlainObject(ref, "extra", refPath, errors);
    const hasId = typeof ref["trajectory_id"] === "string" && ref["trajectory_id"].length > 0;
    const hasPath = typeof ref["trajectory_path"] === "string" && ref["trajectory_path"].length > 0;
    if (!hasId && !hasPath) {
      errors.push(`${refPath}: set trajectory_id or trajectory_path`);
    }
  });
}

function validateMetrics(value: unknown, path: string, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  rejectUnknown(value, METRICS_KEYS, path, errors);
  for (const field of ["prompt_tokens", "completion_tokens", "cached_tokens"] as const) {
    if (value[field] !== undefined && !isNonNegativeInteger(value[field])) {
      errors.push(`${path}.${field}: expected an integer >= 0`);
    }
  }
  if (value["cost_usd"] !== undefined && typeof value["cost_usd"] !== "number") {
    errors.push(`${path}.cost_usd: expected a number`);
  }
  optionalIntegerArray(value, "prompt_token_ids", path, errors);
  optionalIntegerArray(value, "completion_token_ids", path, errors);
  if (value["logprobs"] !== undefined) {
    if (!Array.isArray(value["logprobs"]) || value["logprobs"].some((item) => typeof item !== "number")) {
      errors.push(`${path}.logprobs: expected an array of numbers`);
    }
  }
  optionalPlainObject(value, "extra", path, errors);
}

function validateFinalMetrics(value: unknown, path: string, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  rejectUnknown(value, FINAL_METRICS_KEYS, path, errors);
  for (const field of ["total_prompt_tokens", "total_completion_tokens", "total_cached_tokens", "total_steps"] as const) {
    if (value[field] !== undefined && !isNonNegativeInteger(value[field])) {
      errors.push(`${path}.${field}: expected an integer >= 0`);
    }
  }
  if (value["total_cost_usd"] !== undefined && typeof value["total_cost_usd"] !== "number") {
    errors.push(`${path}.total_cost_usd: expected a number`);
  }
  optionalPlainObject(value, "extra", path, errors);
}

function validateMessage(value: unknown, path: string, errors: string[], required: boolean): void {
  if (value === undefined) {
    if (required) errors.push(`${path}: required`);
    return;
  }
  if (typeof value === "string") return;
  if (!Array.isArray(value)) {
    errors.push(`${path}: expected a string or content-part array`);
    return;
  }
  value.forEach((part, index) => validateContentPart(part, `${path}[${index}]`, errors));
}

function validateContentPart(value: unknown, path: string, errors: string[]): void {
  if (!isPlainObject(value)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  const type = value["type"];
  if (type !== "text" && type !== "image" && type !== "audio") {
    errors.push(`${path}.type: expected "text", "image", or "audio"`);
    return;
  }
  const allowed = type === "text" ? ["type", "text"] : ["type", "source"];
  rejectUnknown(value, allowed, path, errors);
  if (type === "text") {
    if (typeof value["text"] !== "string") errors.push(`${path}.text: required for a text part`);
    return;
  }
  if (!isPlainObject(value["source"])) {
    errors.push(`${path}.source: expected an object`);
    return;
  }
  const source = value["source"];
  const sourceAllowed = type === "audio" ? ["media_type", "path", "duration_sec"] : ["media_type", "path"];
  rejectUnknown(source, sourceAllowed, `${path}.source`, errors);
  const mime = source["media_type"];
  const allowedMime = type === "image" ? IMAGE_MIME : AUDIO_MIME;
  if (typeof mime !== "string" || !allowedMime.has(mime)) {
    errors.push(`${path}.source.media_type: unsupported ${type} MIME type`);
  }
  if (typeof source["path"] !== "string" || source["path"].length === 0) {
    errors.push(`${path}.source.path: expected a non-empty string`);
  }
  if (type === "audio" && source["duration_sec"] !== undefined && typeof source["duration_sec"] !== "number") {
    errors.push(`${path}.source.duration_sec: expected a number`);
  }
}

function toolCallIds(value: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(value)) return ids;
  for (const call of value) {
    if (isPlainObject(call) && typeof call["tool_call_id"] === "string") {
      ids.add(call["tool_call_id"]);
    }
  }
  return ids;
}

function rejectUnknown(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  errors: string[],
): void {
  const permitted = new Set<string>(allowed);
  for (const key of Object.keys(value)) {
    if (!permitted.has(key)) errors.push(`${path}.${key}: unexpected field`);
  }
}

function requireString(value: Record<string, unknown>, key: string, path: string, errors: string[]): void {
  if (typeof value[key] !== "string" || value[key].length === 0) {
    errors.push(`${path}.${key}: expected a non-empty string`);
  }
}

function optionalString(value: Record<string, unknown>, key: string, path: string, errors: string[]): void {
  if (value[key] !== undefined && typeof value[key] !== "string") {
    errors.push(`${path}.${key}: expected a string`);
  }
}

function optionalPlainObject(value: Record<string, unknown>, key: string, path: string, errors: string[]): void {
  if (value[key] !== undefined && !isPlainObject(value[key])) {
    errors.push(`${path}.${key}: expected an object`);
  }
}

function optionalIntegerArray(value: Record<string, unknown>, key: string, path: string, errors: string[]): void {
  const array = value[key];
  if (array === undefined) return;
  if (!Array.isArray(array) || array.some((item) => !isNonNegativeInteger(item))) {
    errors.push(`${path}.${key}: expected an array of integers >= 0`);
  }
}

function isIsoTimestamp(value: unknown): boolean {
  return typeof value === "string" && ISO_8601.test(value) && !Number.isNaN(Date.parse(value));
}

function isNonNegativeInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
