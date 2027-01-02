// Build a new request only from values the caller has already reviewed.
// Retrying a send reuses the result, including the original requestId.
const bytes = (value) => new TextEncoder().encode(value).length;
function required(condition, message = "Review the current selection again.") {
  if (!condition) throw new RangeError(message);
}
function sendFields(id, text, requestId) {
  required(text?.trim() && bytes(text) <= 65536, "Enter up to 64 KiB of text.");
  required(requestId && bytes(requestId) <= 100, "Invalid request ID.");
  return { id, text, requestId };
}
function reviewedModel(target) {
  required(
    target?.catalog &&
      target.model &&
      target.folder &&
      typeof target.thinking === "string",
    "Review the current model and project before sending.",
  );
  return {
    kind: "reviewed-model",
    token: target.catalog,
    name: target.model,
    cursor: target.thinking,
    folder: target.folder,
  };
}

function optionalPurpose(purpose, allowed) {
  if (purpose === undefined) return {};
  required(allowed.includes(purpose), "Unknown run mode.");
  return { purpose };
}

// The identity the server listed for the command that opens this text.
// Typed commands carry none and keep their meaning at delivery.
function chosenCommand(command, text) {
  if (command === undefined) return {};
  required(
    command && bytes(command) <= 300 && text.trimStart().startsWith("/"),
    "Choose the command again.",
  );
  return { command };
}

export function promptRequest(
  op,
  {
    id,
    text,
    requestId,
    target,
    revision,
    model,
    thinking,
    files,
    purpose,
    review,
    command,
  },
) {
  required(op === "prompt" || op === "plan");
  required(!files || files.length <= 8, "Attach up to eight items.");
  const body = {
    op,
    ...sendFields(id, text, requestId),
    ...reviewedModel(target),
    ...optionalPurpose(purpose, op === "plan" ? ["plan"] : ["code", "inspect"]),
  };
  // Keep this activation separate from the text, which a person can edit.
  if (review !== undefined) {
    required(
      op === "prompt" && purpose === "inspect" && review === "changes",
      "Unknown review scope.",
    );
    body.review = review;
  }
  required(command === undefined || op === "prompt");
  Object.assign(body, chosenCommand(command, text));
  if (revision) {
    required(revision.subject && revision.version);
    body.subject = revision.subject;
    body.version = revision.version;
  }
  // An explicit empty string selects inheritance. Omission retains a setting.
  if (model !== undefined) body.model = model;
  if (thinking !== undefined) body.thinking = thinking;
  if (files) body.files = files.map(({ size, ...file }) => file);
  return body;
}

export function approvalRequest(target, event, purpose) {
  return {
    op: event === undefined ? "approve-plan" : "approve",
    ...reviewedModel(target),
    id: target.id,
    subject: event ?? target.document,
    serial: target.document,
    version: target.version,
    flag: target.planning,
    ...(event !== undefined && optionalPurpose(purpose, ["code", "inspect"])),
  };
}

export function turnRequest(
  op,
  { id, turn, name, flag, text, requestId, purpose, kind, command },
) {
  required(turn, "Review the current turn.");
  const body = { op, id, token: turn };
  switch (op) {
    case "steer":
    case "follow_up":
      return {
        ...body,
        ...sendFields(id, text, requestId),
        ...optionalPurpose(purpose, ["code", "inspect"]),
        ...chosenCommand(command, text),
      };
    case "abort":
      return body;
    case "revoke_repeat":
      required(name);
      return { ...body, name };
    case "dialog":
      if (kind === "repeat") {
        required(name && flag === true && !text);
        return { ...body, name, flag, kind, text: "" };
      }
      if (kind) {
        required(
          name &&
            !flag &&
            ["answer", "custom", "skip", "decline"].includes(kind),
        );
        required(bytes(text || "") <= 1024, "Enter up to 1 KiB of text.");
        return { ...body, name, kind, text: kind === "skip" ? "" : text || "" };
      }
      required(name && typeof flag === "boolean");
      return {
        ...body,
        name,
        flag,
        text: flag ? text || "" : "",
        ...(!flag && { kind: "cancel" }),
      };
    default:
      throw new RangeError("Unknown turn control.");
  }
}

export function accessRequest(
  op,
  { id, subject, role, name, kind, flag },
  stamp,
) {
  required(stamp, "Reopen the access list to make changes.");
  const body = { op, token: stamp };
  switch (op) {
    case "grant":
    case "invite":
      required(id && (op === "invite" || subject));
      required(
        Number.isInteger(role) && role >= (op === "grant" ? 0 : 1) && role <= 4,
      );
      return { ...body, id, role, ...(op === "grant" && { subject }) };
    case "inherit":
    case "withdraw":
      required(id && subject);
      return { ...body, id, subject };
    case "privacy":
      required(id && typeof flag === "boolean");
      return { ...body, id, flag };
    case "work":
    case "block":
      required(subject && typeof flag === "boolean");
      return { ...body, subject, flag };
    case "pair":
      required(subject);
      return { ...body, subject };
    case "group":
      required(name);
      return { ...body, name };
    case "member":
      required(id && subject && typeof flag === "boolean");
      return { ...body, id, subject, flag };
    case "retire":
      required(subject && name && (kind === "group" || kind === "person"));
      return { ...body, subject, kind, name };
    default:
      throw new RangeError("Unknown access change.");
  }
}
