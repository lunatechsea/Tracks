// Comments: threads on a version, optionally
// pinned to a time, one level of replies, @mentions emailed to members.

import { randomUUID } from 'node:crypto';
import type { Comment, CreateCommentRequest, ListCommentsResponse, UpdateCommentRequest } from '@tracks/shared';
import type { Caller } from './caller.ts';
import type { Deps } from './deps.ts';
import { requireFile } from './files.ts';
import { HttpError } from './http.ts';
import { requireAccess } from './membership.ts';
import type { CommentItem } from './store.ts';

export async function listComments({ store }: Deps, caller: Caller, projectId: string, fileId: string): Promise<ListCommentsResponse> {
  await requireAccess(store, projectId, caller);
  await requireFile(store, projectId, fileId);
  const comments = await store.listComments(fileId);
  return { comments: comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(toDto) };
}

export async function createComment(
  deps: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  body: CreateCommentRequest,
  now = new Date(),
): Promise<Comment> {
  const { store } = deps;
  await requireAccess(store, projectId, caller);
  const file = await requireFile(store, projectId, fileId);

  let versionNo = body.versionNo;
  let atSec = body.atSec ?? null;
  const parentId = body.parentId ?? null;
  if (parentId) {
    const parent = (await store.listComments(fileId)).find((c) => c.commentId === parentId);
    if (!parent || parent.deleted) throw new HttpError(404, 'not_found', 'No such comment to reply to.');
    if (parent.parentId) throw new HttpError(400, 'invalid_request', 'Reply to the thread, not to a reply.');
    versionNo = parent.versionNo;
    atSec = null;
  }

  const version = await store.getVersion(fileId, versionNo);
  if (!version || version.projectId !== projectId || version.status === 'uploading') {
    throw new HttpError(404, 'not_found', 'No such version.');
  }
  if (atSec !== null && version.durationSec !== undefined && atSec > version.durationSec + 1) {
    throw new HttpError(400, 'invalid_request', 'That time is past the end of the version.');
  }

  const members = await store.listMembers(projectId);
  const memberSubs = new Set(members.map((m) => m.userSub));
  const mentions = [...new Set(body.mentions ?? [])].filter((s) => memberSubs.has(s) && s !== caller.sub);

  const comment: CommentItem = {
    fileId,
    commentId: randomUUID(),
    versionNo,
    atSec: atSec === null ? null : Math.round(atSec * 10) / 10,
    parentId,
    body: body.body,
    authorSub: caller.sub,
    authorName: caller.displayName,
    mentions,
    createdAt: now.toISOString(),
    editedAt: null,
    deleted: false,
  };
  await store.addComment(projectId, comment);

  if (mentions.length) {
    const [project] = await store.getProjects([projectId]);
    await Promise.all(
      mentions.map(async (sub) => {
        const member = members.find((m) => m.userSub === sub)!;
        try {
          const to = member.email || (await deps.directory.emailFor(sub));
          if (!to) return;
          await deps.notifier.mention({
            to,
            recipientName: member.displayName,
            authorName: caller.displayName,
            fileTitle: file.title,
            projectName: project?.name ?? 'Tracks',
            versionNo,
            atSec: comment.atSec,
            body: comment.body,
            link: `https://${deps.siteHost}/file?project=${encodeURIComponent(projectId)}&id=${encodeURIComponent(fileId)}&v=${versionNo}&c=${comment.commentId}`,
          });
        } catch (err) {
          console.error(JSON.stringify({ msg: 'mention email failed', sub, error: String(err) }));
        }
      }),
    );
  }
  return toDto(comment);
}

export async function updateComment(
  { store }: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  commentId: string,
  body: UpdateCommentRequest,
  now = new Date(),
): Promise<Comment> {
  await requireAccess(store, projectId, caller);
  await requireFile(store, projectId, fileId);
  const comment = await requireComment(store, fileId, commentId);
  if (comment.authorSub !== caller.sub) throw new HttpError(403, 'forbidden', 'You can only edit your own comments.');
  const editedAt = now.toISOString();
  await store.editComment(comment, body.body, editedAt);
  return toDto({ ...comment, body: body.body, editedAt });
}

/**
 * The author or an owner. A thread starter with replies is blanked so the
 * replies keep their context; once its last reply goes, it goes too.
 */
export async function deleteComment(
  { store }: Deps,
  caller: Caller,
  projectId: string,
  fileId: string,
  commentId: string,
): Promise<void> {
  const access = await requireAccess(store, projectId, caller);
  await requireFile(store, projectId, fileId);
  const all = await store.listComments(fileId);
  const comment = all.find((c) => c.commentId === commentId && !c.deleted);
  if (!comment) throw new HttpError(404, 'not_found', 'No such comment.');
  if (comment.authorSub !== caller.sub && access.role !== 'owner') {
    throw new HttpError(403, 'forbidden', 'Only its author or a project owner can delete a comment.');
  }

  const replies = all.filter((c) => c.parentId === comment.commentId);
  await store.removeComment(projectId, comment, { soft: replies.length > 0, uncount: true });

  if (comment.parentId) {
    const parent = all.find((c) => c.commentId === comment.parentId);
    const othersLeft = all.some((c) => c.parentId === comment.parentId && c.commentId !== comment.commentId);
    if (parent?.deleted && !othersLeft) await store.removeComment(projectId, parent, { soft: false, uncount: false });
  }
}

async function requireComment(store: Deps['store'], fileId: string, commentId: string): Promise<CommentItem> {
  const comment = (await store.listComments(fileId)).find((c) => c.commentId === commentId);
  if (!comment || comment.deleted) throw new HttpError(404, 'not_found', 'No such comment.');
  return comment;
}

function toDto(c: CommentItem): Comment {
  return {
    commentId: c.commentId,
    versionNo: c.versionNo,
    atSec: c.atSec,
    parentId: c.parentId,
    body: c.deleted ? '' : c.body,
    authorSub: c.authorSub,
    authorName: c.authorName,
    mentions: c.deleted ? [] : c.mentions,
    createdAt: c.createdAt,
    editedAt: c.editedAt,
    deleted: c.deleted,
  };
}
