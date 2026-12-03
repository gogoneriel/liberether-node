/**
 * 'game-code' provider: one Pain-agent brief -> Godot 4 files for the
 * LiberEther MMO (github.com/gogoneriel/liber-mmo).
 *
 * The model call runs here; the hard safety gates run here too, not in the
 * prompt: whatever the model returns is validated against the allowlist
 * (paths, extensions, size, forbidden calls) before it leaves this machine.
 * The Pain agent re-checks the same rules before opening a pull request;
 * the repo's CI runs them a third time on the PR.
 */

export const GAME_SYSTEM_PROMPT = [
  'You are a Godot 4 gameplay code generator for the LiberEther MMO, an',
  'open-source web3 MMORPG (github.com/gogoneriel/liber-mmo).',
  'Given a task brief and repository context, you return the files that',
  'implement the task.',
  '',
  'Rules:',
  '- Godot 4.x GDScript only, typed where practical. One commit-sized change.',
  '- Return every file the brief names, including the unit test file.',
  '  A result that omits a named target file fails acceptance.',
  '- Only these directories: scripts/, scenes/, docs/design/, assets/.',
  '- Only these extensions: .gd, .tscn, .tres, .md.',
  '- Never call OS.execute, OS.shell_execute, OS.shell_open, OS.create_process,',
  '  OS.move_file_to_trash, FileAccess outside user://, DirAccess outside user://,',
  '  load any GDExtension or native plugin, or open any URL or network address',
  '  that is not the game multiplayer server.',
  '- No secrets, keys, or contract addresses in code or assets.',
  '- If the brief cannot be built as written, return {"files":[],"note":"<why>"}.',
  '',
  'Return ONLY a JSON object, no markdown fences, no prose:',
  '{"files":[{"path":"scripts/example.gd","content":"<full file content>"}]}',
].join('\n');

const ALLOWED_PREFIXES = ['scripts/', 'scenes/', 'docs/design/', 'assets/'];
const ALLOWED_EXTENSIONS = /\.(gd|tscn|tres|md)$/;
const MAX_FILES = 20;
const MAX_FILE_BYTES = 64_000;
const MAX_TOTAL_BYTES = 200_000;
const FORBIDDEN_CALLS = [
  'OS.execute',
  'OS.execute_with_pipe',
  'OS.shell_execute',
  'OS.shell_open',
  'OS.shell_show_in_file_manager',
  'OS.create_process',
  'OS.create_instance',
  'OS.move_file_to_trash',
  'GDExtension',
  'gdextension',
  'ClassDB',
];

function validPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 200) return false;
  if (path.includes('..') || path.startsWith('/') || path.includes('\\')) return false;
  if (!ALLOWED_PREFIXES.some((prefix) => path.startsWith(prefix))) return false;
  if (!ALLOWED_EXTENSIONS.test(path)) return false;
  return true;
}

function forbiddenCall(content) {
  for (const call of FORBIDDEN_CALLS) {
    if (content.includes(call)) return call;
  }
  return null;
}

/** Parses and validates the model reply into the stored result object. */
export function parseGameCodeFiles(text) {
  let parsed;
  try {
    const cleaned = String(text)
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('game_code_bad_json');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('game_code_bad_json');
  }
  if (!Array.isArray(parsed.files)) {
    throw new Error('game_code_no_files');
  }
  if (parsed.files.length === 0) {
    return { files: [], note: typeof parsed.note === 'string' ? parsed.note.slice(0, 500) : '' };
  }
  if (parsed.files.length > MAX_FILES) {
    throw new Error('game_code_too_many_files');
  }

  const files = [];
  let total = 0;
  for (const entry of parsed.files) {
    const path = entry?.path;
    const content = entry?.content;
    if (!validPath(path)) throw new Error(`game_code_bad_path`);
    if (typeof content !== 'string' || content.length === 0) throw new Error('game_code_empty_file');
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw new Error('game_code_file_too_large');
    const banned = forbiddenCall(content);
    if (banned) throw new Error(`game_code_forbidden_call_${banned.replace(/\./g, '_')}`);
    total += Buffer.byteLength(content, 'utf8');
    if (total > MAX_TOTAL_BYTES) throw new Error('game_code_total_too_large');
    files.push({ path, content });
  }

  return { files };
}

export async function runGameCode(job, config) {
  const brief = job.payload?.brief;
  if (typeof brief !== 'string' || brief.trim().length === 0) {
    throw new Error('missing_brief');
  }
  const context = typeof job.payload?.context === 'string' ? job.payload.context : '';

  const userContent =
    `Task brief:\n${brief}` + (context ? `\n\nRepository context:\n${context}` : '');

  // JSON mode: small local models (Ollama) and the GLM API both accept it,
  // and it is the difference between a parseable game file and a broken one.
  // A strict endpoint that rejects the field gets one retry without it.
  const callChat = async (jsonMode) => {
    const res = await fetch(`${config.glm.apiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.glm.apiKey}`,
      },
      body: JSON.stringify({
        model: config.glm.model,
        messages: [
          { role: 'system', content: GAME_SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(300_000),
    });
    return res;
  };

  let res = await callChat(true);
  if (res.status === 400) {
    res = await callChat(false);
  }

  if (!res.ok) {
    throw new Error(`glm_api_${res.status}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('glm_empty_response');
  }

  const { files, note } = parseGameCodeFiles(text);
  if (files.length === 0) {
    throw new Error(`game_code_unbuildable${note ? ': ' + note.slice(0, 200) : ''}`);
  }

  return {
    files,
    model: config.glm.model,
    usage: data?.usage ? { total_tokens: data.usage.total_tokens ?? null } : null,
  };
}
