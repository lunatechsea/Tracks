// Mention emails through the 15-email SES identity. Sending
// never fails the comment: errors are logged and swallowed by the caller.

import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

export type MentionEmail = {
  to: string;
  recipientName: string;
  authorName: string;
  fileTitle: string;
  projectName: string;
  versionNo: number;
  atSec: number | null;
  body: string;
  link: string;
};

export interface Notifier {
  mention(email: MentionEmail): Promise<void>;
}

export function sesNotifier(opts: { from: string; replyTo: string; client?: SESv2Client }): Notifier {
  const client = opts.client ?? new SESv2Client({});
  return {
    async mention(m) {
      const { subject, text, html } = mentionContent(m);
      await client.send(
        new SendEmailCommand({
          FromEmailAddress: opts.from,
          ReplyToAddresses: [opts.replyTo],
          Destination: { ToAddresses: [m.to] },
          Content: {
            Simple: {
              Subject: { Data: subject, Charset: 'UTF-8' },
              Body: { Text: { Data: text, Charset: 'UTF-8' }, Html: { Data: html, Charset: 'UTF-8' } },
            },
          },
        }),
      );
    },
  };
}

export function mentionContent(m: MentionEmail) {
  const at = m.atSec === null ? '' : ` at ${clock(m.atSec)}`;
  const where = `${m.fileTitle} (v${m.versionNo}${at}) in ${m.projectName}`;
  const subject = `${m.authorName} mentioned you on ${m.fileTitle}`;
  const text = `${m.authorName} mentioned you on ${where}:\n\n${m.body}\n\nOpen it: ${m.link}\n`;
  const html = `<p>${esc(m.authorName)} mentioned you on <strong>${esc(m.fileTitle)}</strong> (v${m.versionNo}${esc(at)}) in ${esc(m.projectName)}:</p>
<blockquote style="margin:0;padding:8px 12px;border-left:3px solid #0284c7;white-space:pre-wrap">${esc(m.body)}</blockquote>
<p><a href="${esc(m.link)}">Open it in Tracks</a></p>`;
  return { subject, text, html };
}

function clock(sec: number): string {
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
