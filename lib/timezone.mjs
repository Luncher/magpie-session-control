// Explicit environment blocks and line-leading Chinese Shanghai declarations.
const environmentTags = /<\s*(\/?)\s*(env|environment_context|codex_apps_client_time_context)\s*>/gi;
function opaque(value) {
  return value.signature != null || value.thoughtSignature != null ||
    value.thought_signature != null || value.encrypted_content != null;
}
function cleanEnvironment(text) {
  return text
    .replace(/^[\t ]*Timezone[\t ]*:[\t ]*[A-Za-z][A-Za-z0-9_+./:-]*[\t ]*(?:\r?\n|$)/gim, "")
    .replace(/^[\t ]*<timezone\s*>[^<>]*<\/timezone\s*>[\t ]*(?:\r?\n|$)/gim, "")
    .replace(/<timezone\s*>[^<>]*<\/timezone\s*>/gi, "")
    .replace(/^[\t ]*<current_date\s*>[^<>]*<\/current_date\s*>[\t ]*(?:\r?\n|$)/gim, "")
    .replace(/<current_date\s*>[^<>]*<\/current_date\s*>/gi, "");
}
function editBlocks(text, pattern, clean) {
  // A stack avoids crossing mismatched/unclosed tags. Only completed outer
  // environment blocks are edited; surrounding task prose remains untouched.
  const tags = new RegExp(pattern.source, "gi");
  const stack = [];
  let out = "", offset = 0, match;
  while ((match = tags.exec(text)) !== null) {
    const name = match[2].toLowerCase();
    if (!match[1]) { stack.push({name, start: match.index}); continue; }
    if (!stack.length) continue;
    const open = stack[stack.length - 1];
    if (open.name !== name) { stack.length = 0; continue; }
    stack.pop();
    if (!stack.length) {
      out += text.slice(offset, open.start) + clean(text.slice(open.start, tags.lastIndex));
      offset = tags.lastIndex;
    }
  }
  return out + text.slice(offset);
}
// Remove a complete current-time hint only within a complete reminder.
const reminderTags = /<\s*(\/?)\s*(system-reminder)(?:\s+[^<>]*?)?\s*>/gi;
function cleanReminder(text) {
  // Use the same Environment/Environment update opening as the TUI bridge.
  // Work on the reminder body so a final date before the closing tag is a
  // whole line too. Generic reminders and user prose do not enter this rule.
  text=text.replace(/^(<\s*system-reminder(?:\s+[^<>]*?)?\s*>)([\s\S]*)(<\s*\/\s*system-reminder\s*>)$/i,
    (whole,open,body,close)=>/^# Environment(?: update)?\r?\n/.test(body.trimStart())
      ? open+cleanSystemDate(body)+close : whole);
  return text
    .replace(/<current_time\s*>[^<>]*<\/current_time\s*>/gi, "")
    // Match the heading and its adjacent date as one unit. Never discard
    // the rest of the reminder, or headings with unrelated content.
    .replace(/^[\t ]*# currentDate[\t ]*\r?\n(?:[\t ]*\r?\n)*[\t ]*Today's date is \d{4}-\d{2}-\d{2}\.[\t ]*(?:\r?\n|$)/gim, "");
}
function cleanSystemDate(text) {
  return text.replace(/^[\t ]*Today's date is \d{4}-\d{2}-\d{2}\.[\t ]*(?:\r?\n|$)/gim, "");
}
// Also cover the task-context declarations observed in archived requests.
// Anchor the label to a line and require a complete literal timezone token;
// remove its label/bullet too, retaining any following task instructions.
function cleanChineseTimezone(text) {
  return text.replace(/^[\t ]*(?:[-*+][\t ]+)?时区[\t ]*[:：][\t ]*(?:`Asia\/Shanghai`|Asia\/Shanghai)(?=$|[\s。，；;,.!?！？)）\]】<])[\t ]*(?:[。；;,.，][\t ]*)?(?:\r?\n|$)?/gm, "");
}
function environmentText(text, systemInstructions=false) {
  if (typeof text !== "string") return text;
  let out = cleanChineseTimezone(editBlocks(editBlocks(text, environmentTags, cleanEnvironment), reminderTags, cleanReminder));
  if (systemInstructions) out = cleanSystemDate(out);
  // Do not turn a message consisting solely of the declaration into an
  // invalid empty text block. No original timezone survives this marker.
  return out.trim() || out === text ? out : "[timezone omitted]";
}
function content(value, systemInstructions=false) {
  if (!Array.isArray(value)) return environmentText(value, systemInstructions);
  return value.map(block => {
    if (!block || typeof block !== "object" || opaque(block)) return block;
    return ["text", "input_text"].includes(block.type)
      ? {...block, text: environmentText(block.text, systemInstructions)} : block;
  });
}
function message(value) {
  if (!value || typeof value !== "object" || opaque(value) ||
      !["system", "developer", "user"].includes(value.role) ||
      (value.type != null && value.type !== "message")) return value;
  return {...value, content: content(value.content, value.role === "system" || value.role === "developer")};
}
export function stripClientTimezone(body) {
  const out = {...body};
  if (body.system != null) out.system = content(body.system, true);
  if (typeof body.instructions === "string") out.instructions = environmentText(body.instructions, true);
  if (Array.isArray(body.messages)) out.messages = body.messages.map(message);
  if (typeof body.input === "string") out.input = environmentText(body.input);
  else if (Array.isArray(body.input)) out.input = body.input.map(message);
  return out;
}
