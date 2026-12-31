import { createHash } from "node:crypto";
import { closeSync, fstatSync, readSync } from "node:fs";
import { isOriginalPi } from "../agents/pi/pi.ts";
import { parsePiFileRef, PI_IMAGE_DIGEST, PI_IMAGE_REF, PI_SESSION_ID } from "../../../packages/protocol/terminal-images.ts";
import { imageType, MAX_IMAGE_BYTES } from "../agents/common/codex-images.ts";
import { ConversationUnavailable, openBound, readBound } from "../agents/common/conversation-shared.ts";
import { resolveAgent } from "../agents/common/pane-context.ts";
import { herdrSocketPath, sessionSnapshot } from "../herdr/client.ts";
import type { FileSafetyScope } from "./files/file-view.ts";
import { openVerifiedAbsolute } from "./files/fs-safety.ts";
import { piTranscriptImage } from "../panes/transcript-images.ts";
import { resolveTranscript } from "../panes/transcript-paths.ts";
import { forgets, forgottenSince, rememberPaneRead } from "../panes/transcript-state.ts";

type Picture = { mediaType: string; bytes: Uint8Array<ArrayBuffer> };

/**
 * A terminal marker is untrusted. Resolve the pane as for Chat, never a transcript named by the
 * request. Both the session header and the selected branch must come from the very file the Pi
 * lookup authorized. A paste is a file read, available only here, never by ref alone.
 */
export async function piBoundImage(
  paneId: string, ref: string, binding: { session: string; digest: string }, fileScope: FileSafetyScope | null,
): Promise<Picture | null> {
  const file = parsePiFileRef(ref);
  if (file === null ? !PI_IMAGE_REF.test(ref) : fileScope === null) return null;
  if (!PI_SESSION_ID.test(binding.session) || !PI_IMAGE_DIGEST.test(binding.digest)) return null;
  const socket = herdrSocketPath();
  const before = forgets;
  const { panes } = await sessionSnapshot();
  const pane = panes.find((candidate) => candidate.pane_id === paneId);
  if (!pane?.cwd || !isOriginalPi(resolveAgent(pane).agent)) return null;
  let transcript;
  try { transcript = await resolveTranscript(pane, pane.cwd, undefined, panes); }
  catch (error) { if (error instanceof ConversationUnavailable) return null; throw error; }
  if (transcript.source !== "pi-transcript" || !transcript.piFile || herdrSocketPath() !== socket || forgottenSince(paneId, before)) return null;
  const { path, piSelection } = transcript;
  rememberPaneRead(paneId, path);
  let fd: number | undefined;
  try {
    fd = openBound(path);
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || `${stat.dev}:${stat.ino}` !== transcript.piFile) return null;
    const buffer = Buffer.alloc(4096);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    const end = buffer.subarray(0, length).indexOf(0x0a);
    if (end < 0 && BigInt(length) !== stat.size) return null;
    const header = JSON.parse(buffer.toString("utf8", 0, end < 0 ? length : end)) as { type?: unknown; id?: unknown } | null;
    if (header?.type !== "session" || header.id !== binding.session) return null;
    const image = file !== null && fileScope !== null ? pastedPicture(file.path, fileScope)
      : readBound([[path, stat]], () => piTranscriptImage(path, ref, piSelection?.leaf));
    if (!image || createHash("sha256").update(image.bytes).digest("hex").slice(0, 32) !== binding.digest) return null;
    return image;
  } catch { return null; } // unreadable header, changed transcript or refused file
  finally { if (fd !== undefined) closeSync(fd); }
}

/** Apply the host's file policy (including its protected state directories), and read only the
 * verified regular file handle. A path or suffix is not evidence of an image, only its bytes are. */
function pastedPicture(path: string, scope: FileSafetyScope): Picture | null {
  // A POSIX path starting with two slashes must never become a network share on Windows.
  if (process.platform === "win32" && !/^[A-Za-z]:[\\/]/.test(path)) return null;
  const opened = openVerifiedAbsolute(path, "file", scope);
  if (!opened) return null;
  const { handle, stat } = opened;
  try {
    if (stat.size <= 0 || stat.size > MAX_IMAGE_BYTES) return null;
    const bytes = Buffer.alloc(stat.size);
    for (let at = 0; at < bytes.length;) {
      const got = handle.read(bytes, at, bytes.length - at, at);
      if (got === 0) return null;
      at += got;
    }
    const after = handle.stat();
    if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs) return null;
    const mediaType = imageType(bytes);
    return mediaType === null ? null : { mediaType, bytes };
  } finally { handle.close(); }
}
