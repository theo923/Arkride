import { writeFileSync } from 'node:fs';
import type { AgentEvent } from './wire.ts';

const RATE_LIMIT =
  /rate.?limit|too many requests|\b429\b|usage.?limit|limit_reached|usage_not_included|quota.?(?:exceeded|reached|exhausted|insufficient)|insufficient.?quota|usage quota has been exhausted|resource.?exhausted|out of (?:extra )?usage|hit your (?:\w+ )?limit/i;

/** What wakes a worker that stopped on a rate limit, sent through the orchestrator. */
export const CONTINUE_PROMPT = 'Continue your task where you left off.';

export const isRateLimit = (error: string | undefined) => error !== undefined && RATE_LIMIT.test(error);

/**
 * Whether `event` shows that the provider is refusing the agent's model for now (true), that a request got through
 * or failed for another reason (false), or neither (undefined). Only omp's error fields count, never what was said.
 */
export function rateLimitSignal(event: AgentEvent): boolean | undefined {
  if (event.type === 'auto_retry_start') return isRateLimit(event.errorMessage) || undefined;
  if (event.type === 'auto_retry_end') return event.success ? false : isRateLimit(event.finalError) || undefined;
  if (event.type !== 'message_end' || event.message.role !== 'assistant') return undefined;
  const { stopReason, errorMessage } = event.message;
  if (stopReason === 'aborted') return undefined;
  return stopReason === 'error' && isRateLimit(errorMessage);
}

/**
 * omp's answer to `/switch`, sent to a worker: true when it names `model`, the reason when it refused. A
 * `model_changed` event names no model: a fallback raises it too, so it says nothing.
 */
export function switchReply(event: AgentEvent, model: string): true | string | undefined {
  // The command's own output waits for the end of a run that is under way; progress reports the model sooner.
  if (event.type !== 'message_end' || event.message.customType !== 'slash-command-output') return undefined;
  const { content } = event.message;
  const text = typeof content === 'string' ? content : content.map(block => block.text ?? '').join('');
  if (text === `Session-only model: ${model}.`) return true;
  return /^(?:Unknown model:|Failed to switch model)/.test(text) ? text : undefined;
}

/** A model for a stopped worker, as the extension reads it. `token` names the file it answers in. */
export interface ModelRequest {
  token: string;
  model: string;
  thinking: string;
}

/**
 * An omp extension that puts a worker that is not running on another model. omp has no command for that, and one sent
 * once the worker runs again comes after its first request. Every worker session runs its own instance: an idle one
 * sees the request as it is written, a parked one as it is revived, before its turn.
 */
const extension = (file: string) => `import { readFileSync, watch, writeFileSync } from 'node:fs';
const FILE = ${JSON.stringify(file)};

export default function (pi) {
  let watcher, taken;
  pi.on('session_start', async (_event, ctx) => {
    const { kind, id } = ctx.agent;
    if (kind !== 'sub') return;
    const apply = async () => {
      let request;
      try {
        request = JSON.parse(readFileSync(FILE, 'utf8'))[id];
      } catch {
        return; // Half written: its own change follows.
      }
      if (!request || request.token === taken) return;
      taken = request.token;
      let error;
      try {
        const model = ctx.models.resolve(request.model);
        if (!model || !(await pi.setModel(model))) error = 'Unknown model: ' + request.model;
        else if (request.thinking) pi.setThinkingLevel(request.thinking);
      } catch (cause) {
        error = cause.message;
      }
      writeFileSync(FILE + '.' + request.token, JSON.stringify({ error }));
    };
    watcher?.close();
    watcher = watch(FILE, { persistent: false }, () => void apply());
    // Windows reports a deleted file as an error, which unhandled would take omp down.
    watcher.on('error', () => watcher.close());
    await apply();
  });
  pi.on('session_shutdown', () => watcher?.close());
}
`;

/** Writes the extension and its empty request file, and returns omp's arguments for it. */
export function recoveryArgs(file: string, requests: string) {
  writeFileSync(requests, '{}');
  writeFileSync(file, extension(requests));
  return ['-e', file];
}
