// DynamoDB access for the API. Handlers depend on the `Store` interface so
// unit tests can pass an in-memory fake; the real table is exercised by
// invoking the deployed Lambda.

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  type BatchGetCommandOutput,
  BatchWriteCommand,
  type BatchWriteCommandInput,
  type BatchWriteCommandOutput,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  type QueryCommandInput,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { keys, queries, type ProjectRole, type VersionStatus } from '@tracks/shared';

export type Membership = {
  projectId: string;
  userSub: string;
  role: ProjectRole;
  displayName: string;
  /** Missing on older memberships. */
  email?: string;
  joinedAt: string;
};

export type Project = {
  projectId: string;
  name: string;
  createdBy: string;
  createdAt: string;
};

export type FileItem = {
  projectId: string;
  fileId: string;
  /** null at the project root. */
  folderId: string | null;
  title: string;
  notes: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  versionCount: number;
  latestVersion: number | null;
  /** Chosen default version; null follows latestVersion. */
  pinnedVersion: number | null;
  commentCount: number;
};

export type CommentItem = {
  fileId: string;
  commentId: string;
  versionNo: number;
  atSec: number | null;
  parentId: string | null;
  body: string;
  authorSub: string;
  authorName: string;
  mentions: string[];
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
};

export type VersionItem = {
  projectId: string;
  fileId: string;
  versionNo: number;
  s3KeyOriginal: string;
  /** Set by the processor once the preview exists. */
  s3KeyPreview?: string;
  durationSec?: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  partCount: number;
  status: VersionStatus;
  uploadId?: string;
  uploadedBy: string;
  uploadedByName: string;
  createdAt: string;
  /** Epoch seconds; set while uploading so abandoned uploads expire. */
  ttl?: number;
};

export type FolderItem = {
  projectId: string;
  folderId: string;
  name: string;
  /** null at the project root. */
  parentId: string | null;
  createdBy: string;
  createdAt: string;
};

export interface Store {
  getMembership(projectId: string, userSub: string): Promise<Membership | undefined>;
  listMembershipsForUser(userSub: string): Promise<Membership[]>;
  getProjects(projectIds: string[]): Promise<Project[]>;
  listAllProjects(): Promise<Project[]>;
  countMembers(projectId: string): Promise<number>;
  createProjectWithOwner(project: Project, owner: Membership): Promise<void>;
  renameProject(projectId: string, name: string): Promise<void>;
  /** Adds a membership; false if the user is already a member. */
  putMembership(membership: Membership): Promise<boolean>;
  updateMemberRole(projectId: string, userSub: string, role: ProjectRole): Promise<void>;
  deleteMembership(projectId: string, userSub: string): Promise<void>;
  /** Deletes a file's Version items and the File item. */
  deleteFileItems(projectId: string, fileId: string): Promise<void>;
  /** Deletes every item in the project's partition (META, memberships, files). */
  deleteProjectItems(projectId: string): Promise<void>;

  listMembers(projectId: string): Promise<Membership[]>;

  listComments(fileId: string): Promise<CommentItem[]>;
  /** Adds the comment and bumps the file's commentCount, together. */
  addComment(projectId: string, comment: CommentItem): Promise<void>;
  editComment(comment: CommentItem, body: string, editedAt: string): Promise<void>;
  /** Hard delete, or `soft` to blank a thread starter that has replies. `uncount` lowers commentCount. */
  removeComment(projectId: string, comment: CommentItem, opts: { soft: boolean; uncount: boolean }): Promise<void>;

  listFiles(projectId: string): Promise<FileItem[]>;
  listFolders(projectId: string): Promise<FolderItem[]>;
  putFolder(folder: FolderItem): Promise<void>;
  updateFolder(projectId: string, folderId: string, changes: { name?: string; parentId?: string | null }): Promise<void>;
  deleteFolders(projectId: string, folderIds: string[]): Promise<void>;
  updateFile(
    projectId: string,
    fileId: string,
    changes: { title?: string; folderId?: string | null; pinnedVersion?: number | null },
    now: string,
  ): Promise<void>;
  getFile(projectId: string, fileId: string): Promise<FileItem | undefined>;
  createFile(file: FileItem): Promise<void>;
  /** Atomically takes the file's next version number. */
  allocateVersion(projectId: string, fileId: string, now: string): Promise<number>;

  listVersions(fileId: string): Promise<VersionItem[]>;
  getVersion(fileId: string, versionNo: number): Promise<VersionItem | undefined>;
  findVersionByUpload(fileId: string, uploadId: string): Promise<VersionItem | undefined>;
  putVersion(version: VersionItem): Promise<void>;
  /** uploading -> processing; clears the expiry. False if it wasn't uploading. */
  markVersionUploaded(version: VersionItem, now: string): Promise<boolean>;
  /** Deletes a version that's still uploading. False if it wasn't. */
  deleteUploadingVersion(fileId: string, versionNo: number): Promise<boolean>;
}

export function dynamoStore(tableName: string, client = new DynamoDBClient({})): Store {
  const doc = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });

  /**
   * An UpdateItem on an existing item: SET the defined `sets`; for each
   * `nullable` field, SET a string or REMOVE it when null (root).
   */
  function changeExpression(
    key: { PK: string; SK: string },
    sets: Record<string, string | undefined>,
    nullable: Record<string, string | number | null | undefined>,
  ) {
    const set: string[] = [];
    const remove: string[] = [];
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(sets)) {
      if (v === undefined) continue;
      names[`#${k}`] = k;
      values[`:${k}`] = v;
      set.push(`#${k} = :${k}`);
    }
    for (const [k, v] of Object.entries(nullable)) {
      if (v === undefined) continue;
      names[`#${k}`] = k;
      if (v === null) remove.push(`#${k}`);
      else {
        values[`:${k}`] = v;
        set.push(`#${k} = :${k}`);
      }
    }
    return {
      TableName: tableName,
      Key: key,
      UpdateExpression: [set.length && `SET ${set.join(', ')}`, remove.length && `REMOVE ${remove.join(', ')}`]
        .filter(Boolean)
        .join(' '),
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: names,
      ...(Object.keys(values).length ? { ExpressionAttributeValues: values } : {}),
    };
  }

  /** BatchWrite deletes in chunks of 25, retrying unprocessed items. */
  async function batchDelete(keyList: Record<string, unknown>[]) {
    for (let i = 0; i < keyList.length; i += 25) {
      let pending: BatchWriteCommandInput['RequestItems'] | undefined = {
        [tableName]: keyList.slice(i, i + 25).map((Key) => ({ DeleteRequest: { Key } })),
      };
      for (let attempt = 0; pending && Object.keys(pending).length > 0; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
        const out: BatchWriteCommandOutput = await doc.send(new BatchWriteCommand({ RequestItems: pending }));
        pending = out.UnprocessedItems;
      }
    }
  }

  async function queryAll(input: Omit<QueryCommandInput, 'TableName' | 'ExclusiveStartKey'>) {
    const items: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const out = await doc.send(new QueryCommand({ ...input, TableName: tableName, ExclusiveStartKey: start }));
      items.push(...(out.Items ?? []));
      start = out.LastEvaluatedKey;
    } while (start);
    return items;
  }

  return {
    async getMembership(projectId, userSub) {
      const out = await doc.send(
        new GetCommand({ TableName: tableName, Key: pk(keys.membership(projectId, userSub)) }),
      );
      return out.Item ? toMembership(out.Item) : undefined;
    },

    async listMembershipsForUser(userSub) {
      const q = queries.projectsForUser(userSub);
      const items = await queryAll({
        IndexName: q.indexName,
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': q.GSI1PK },
      });
      return items.map(toMembership);
    },

    async getProjects(projectIds) {
      const projects: Project[] = [];
      // BatchGet takes at most 100 keys per call.
      for (let i = 0; i < projectIds.length; i += 100) {
        let pending: Record<string, unknown>[] | undefined = projectIds
          .slice(i, i + 100)
          .map((id) => keys.project(id));
        while (pending && pending.length > 0) {
          const out: BatchGetCommandOutput = await doc.send(
            new BatchGetCommand({ RequestItems: { [tableName]: { Keys: pending } } }),
          );
          for (const item of out.Responses?.[tableName] ?? []) projects.push(toProject(item));
          pending = out.UnprocessedKeys?.[tableName]?.Keys;
        }
      }
      return projects;
    },

    async listAllProjects() {
      const q = queries.allProjects();
      const items = await queryAll({
        IndexName: q.indexName,
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': q.GSI1PK },
      });
      return items.map(toProject);
    },

    async countMembers(projectId) {
      const q = queries.projectMembers(projectId);
      let count = 0;
      let start: Record<string, unknown> | undefined;
      do {
        const out = await doc.send(
          new QueryCommand({
            TableName: tableName,
            KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
            ExpressionAttributeValues: { ':pk': q.PK, ':sk': q.skPrefix },
            Select: 'COUNT',
            ExclusiveStartKey: start,
          }),
        );
        count += out.Count ?? 0;
        start = out.LastEvaluatedKey;
      } while (start);
      return count;
    },

    async listMembers(projectId) {
      const q = queries.projectMembers(projectId);
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: { ':pk': q.PK, ':sk': q.skPrefix },
      });
      return items.map(toMembership);
    },

    async listFiles(projectId) {
      const q = queries.projectFiles(projectId);
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: { ':pk': q.PK, ':sk': q.skPrefix },
      });
      return items.map(toFile);
    },

    async listFolders(projectId) {
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: { ':pk': keys.project(projectId).PK, ':sk': 'FOLDER#' },
      });
      return items.map(toFolder);
    },

    async putFolder(f) {
      await doc.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...keys.folder(f.projectId, f.folderId),
            type: 'Folder',
            name: f.name,
            parentId: f.parentId ?? undefined,
            createdBy: f.createdBy,
            createdAt: f.createdAt,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
    },

    async updateFolder(projectId, folderId, { name, parentId }) {
      await doc.send(new UpdateCommand(changeExpression(keys.folder(projectId, folderId), { name }, { parentId })));
    },

    async deleteFolders(projectId, folderIds) {
      await batchDelete(folderIds.map((id) => keys.folder(projectId, id)));
    },

    async updateFile(projectId, fileId, { title, folderId, pinnedVersion }, now) {
      await doc.send(
        new UpdateCommand(
          changeExpression(keys.file(projectId, fileId), { title, updatedAt: now }, { folderId, pinnedVersion }),
        ),
      );
    },

    async getFile(projectId, fileId) {
      const out = await doc.send(new GetCommand({ TableName: tableName, Key: keys.file(projectId, fileId) }));
      return out.Item ? toFile(out.Item) : undefined;
    },

    async createFile(file) {
      await doc.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...keys.file(file.projectId, file.fileId),
            type: 'File',
            title: file.title,
            notes: file.notes,
            createdBy: file.createdBy,
            createdByName: file.createdByName,
            folderId: file.folderId ?? undefined,
            createdAt: file.createdAt,
            updatedAt: file.updatedAt,
            versionCount: file.versionCount,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
    },

    async allocateVersion(projectId, fileId, now) {
      const out = await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key: keys.file(projectId, fileId),
          UpdateExpression: 'ADD versionCount :one SET updatedAt = :now',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: { ':one': 1, ':now': now },
          ReturnValues: 'UPDATED_NEW',
        }),
      );
      return Number(out.Attributes?.versionCount);
    },

    async listVersions(fileId) {
      const q = queries.fileVersions(fileId);
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: { ':pk': q.PK, ':sk': q.skPrefix },
      });
      return items.map(toVersion);
    },

    async getVersion(fileId, versionNo) {
      const out = await doc.send(new GetCommand({ TableName: tableName, Key: keys.version(fileId, versionNo) }));
      return out.Item ? toVersion(out.Item) : undefined;
    },

    async findVersionByUpload(fileId, uploadId) {
      // A file has few versions, so filtering its partition is cheap.
      const q = queries.fileVersions(fileId);
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        FilterExpression: 'uploadId = :u',
        ExpressionAttributeValues: { ':pk': q.PK, ':sk': q.skPrefix, ':u': uploadId },
      });
      return items[0] ? toVersion(items[0]) : undefined;
    },

    async putVersion(v) {
      await doc.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...keys.version(v.fileId, v.versionNo),
            type: 'Version',
            projectId: v.projectId,
            versionNo: v.versionNo,
            s3KeyOriginal: v.s3KeyOriginal,
            fileName: v.fileName,
            contentType: v.contentType,
            sizeBytes: v.sizeBytes,
            partCount: v.partCount,
            status: v.status,
            uploadId: v.uploadId,
            uploadedBy: v.uploadedBy,
            uploadedByName: v.uploadedByName,
            createdAt: v.createdAt,
            ttl: v.ttl,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
    },

    async markVersionUploaded(v, now) {
      try {
        await doc.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Update: {
                  TableName: tableName,
                  Key: keys.version(v.fileId, v.versionNo),
                  UpdateExpression: 'SET #s = :processing REMOVE #ttl',
                  ConditionExpression: '#s = :uploading',
                  ExpressionAttributeNames: { '#s': 'status', '#ttl': 'ttl' },
                  ExpressionAttributeValues: { ':processing': 'processing', ':uploading': 'uploading' },
                },
              },
              {
                Update: {
                  TableName: tableName,
                  Key: keys.file(v.projectId, v.fileId),
                  UpdateExpression: 'SET updatedAt = :now',
                  ConditionExpression: 'attribute_exists(PK)',
                  ExpressionAttributeValues: { ':now': now },
                },
              },
            ],
          }),
        );
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },

    async deleteUploadingVersion(fileId, versionNo) {
      try {
        await doc.send(
          new DeleteCommand({
            TableName: tableName,
            Key: keys.version(fileId, versionNo),
            ConditionExpression: '#s = :uploading',
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: { ':uploading': 'uploading' },
          }),
        );
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },

    async renameProject(projectId, name) {
      await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key: keys.project(projectId),
          UpdateExpression: 'SET #n = :name',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#n': 'name' },
          ExpressionAttributeValues: { ':name': name },
        }),
      );
    },

    async putMembership(m) {
      try {
        await doc.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              ...keys.membership(m.projectId, m.userSub),
              type: 'Membership',
              role: m.role,
              displayName: m.displayName,
              email: m.email,
              joinedAt: m.joinedAt,
            },
            ConditionExpression: 'attribute_not_exists(PK)',
          }),
        );
        return true;
      } catch (err) {
        if (isConditionFailure(err)) return false;
        throw err;
      }
    },

    async updateMemberRole(projectId, userSub, role) {
      await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key: pk(keys.membership(projectId, userSub)),
          UpdateExpression: 'SET #r = :role',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#r': 'role' },
          ExpressionAttributeValues: { ':role': role },
        }),
      );
    },

    async deleteMembership(projectId, userSub) {
      await doc.send(new DeleteCommand({ TableName: tableName, Key: pk(keys.membership(projectId, userSub)) }));
    },

    async deleteFileItems(projectId, fileId) {
      // The file's own partition holds its versions and comments.
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `FILE#${fileId}` },
        ProjectionExpression: 'PK, SK',
      });
      await batchDelete([...items.map((i) => ({ PK: i.PK, SK: i.SK })), keys.file(projectId, fileId)]);
    },

    async listComments(fileId) {
      const q = queries.fileComments(fileId);
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: { ':pk': q.PK, ':sk': q.skPrefix },
      });
      return items.map(toComment);
    },

    async addComment(projectId, c) {
      await doc.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: tableName,
                Item: {
                  ...keys.comment(c.fileId, c.createdAt, c.commentId),
                  type: 'Comment',
                  commentId: c.commentId,
                  versionNo: c.versionNo,
                  atSec: c.atSec ?? undefined,
                  parentId: c.parentId ?? undefined,
                  body: c.body,
                  authorSub: c.authorSub,
                  authorName: c.authorName,
                  mentions: c.mentions.length ? c.mentions : undefined,
                  createdAt: c.createdAt,
                },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Update: {
                TableName: tableName,
                Key: keys.file(projectId, c.fileId),
                UpdateExpression: 'ADD commentCount :one',
                ConditionExpression: 'attribute_exists(PK)',
                ExpressionAttributeValues: { ':one': 1 },
              },
            },
          ],
        }),
      );
    },

    async editComment(c, body, editedAt) {
      await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key: keys.comment(c.fileId, c.createdAt, c.commentId),
          UpdateExpression: 'SET body = :body, editedAt = :at',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: { ':body': body, ':at': editedAt },
        }),
      );
    },

    async removeComment(projectId, c, { soft, uncount }) {
      const key = keys.comment(c.fileId, c.createdAt, c.commentId);
      const change = soft
        ? {
            Update: {
              TableName: tableName,
              Key: key,
              UpdateExpression: 'SET deleted = :t, body = :empty REMOVE mentions, atSec',
              ConditionExpression: 'attribute_exists(PK)',
              ExpressionAttributeValues: { ':t': true, ':empty': '' },
            },
          }
        : { Delete: { TableName: tableName, Key: key } };
      await doc.send(
        new TransactWriteCommand({
          TransactItems: [
            change,
            ...(uncount
              ? [
                  {
                    Update: {
                      TableName: tableName,
                      Key: keys.file(projectId, c.fileId),
                      UpdateExpression: 'ADD commentCount :minus',
                      ExpressionAttributeValues: { ':minus': -1 },
                    },
                  },
                ]
              : []),
          ],
        }),
      );
    },

    async deleteProjectItems(projectId) {
      const items = await queryAll({
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': keys.project(projectId).PK },
        ProjectionExpression: 'PK, SK',
      });
      await batchDelete(items.map((i) => ({ PK: i.PK, SK: i.SK })));
    },

    async createProjectWithOwner(project, owner) {
      await doc.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: tableName,
                Item: {
                  ...keys.project(project.projectId),
                  ...keys.projectIndex(project.projectId),
                  type: 'Project',
                  name: project.name,
                  createdBy: project.createdBy,
                  createdAt: project.createdAt,
                },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: tableName,
                Item: {
                  ...keys.membership(owner.projectId, owner.userSub),
                  type: 'Membership',
                  role: owner.role,
                  displayName: owner.displayName,
                  email: owner.email,
                  joinedAt: owner.joinedAt,
                },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
          ],
        }),
      );
    },
  };
}

function pk(k: { PK: string; SK: string }) {
  return { PK: k.PK, SK: k.SK };
}

function afterHash(value: unknown): string {
  return String(value).slice(String(value).indexOf('#') + 1);
}

function toMembership(item: Record<string, unknown>): Membership {
  return {
    projectId: afterHash(item.PK),
    userSub: afterHash(item.SK),
    role: item.role as ProjectRole,
    displayName: String(item.displayName ?? ''),
    email: item.email === undefined ? undefined : String(item.email),
    joinedAt: String(item.joinedAt),
  };
}

function toProject(item: Record<string, unknown>): Project {
  return {
    projectId: afterHash(item.PK),
    name: String(item.name),
    createdBy: String(item.createdBy),
    createdAt: String(item.createdAt),
  };
}

function toFile(item: Record<string, unknown>): FileItem {
  return {
    projectId: afterHash(item.PK),
    fileId: afterHash(item.SK),
    folderId: item.folderId === undefined ? null : String(item.folderId),
    title: String(item.title),
    notes: String(item.notes ?? ''),
    createdBy: String(item.createdBy),
    createdByName: String(item.createdByName ?? ''),
    createdAt: String(item.createdAt),
    updatedAt: String(item.updatedAt),
    versionCount: Number(item.versionCount ?? 0),
    latestVersion: item.latestVersion === undefined ? null : Number(item.latestVersion),
    pinnedVersion: item.pinnedVersion === undefined ? null : Number(item.pinnedVersion),
    commentCount: Math.max(0, Number(item.commentCount ?? 0)),
  };
}

function toVersion(item: Record<string, unknown>): VersionItem {
  return {
    projectId: String(item.projectId),
    fileId: afterHash(item.PK),
    versionNo: Number(item.versionNo),
    s3KeyOriginal: String(item.s3KeyOriginal),
    s3KeyPreview: item.s3KeyPreview === undefined ? undefined : String(item.s3KeyPreview),
    durationSec: item.durationSec === undefined ? undefined : Number(item.durationSec),
    fileName: String(item.fileName),
    contentType: String(item.contentType),
    sizeBytes: Number(item.sizeBytes),
    partCount: Number(item.partCount),
    status: item.status as VersionStatus,
    uploadId: item.uploadId === undefined ? undefined : String(item.uploadId),
    uploadedBy: String(item.uploadedBy),
    uploadedByName: String(item.uploadedByName ?? ''),
    createdAt: String(item.createdAt),
    ttl: item.ttl === undefined ? undefined : Number(item.ttl),
  };
}

/** A failed ConditionExpression, alone or inside a cancelled transaction. */
function isConditionFailure(err: unknown): boolean {
  const name = (err as { name?: string })?.name;
  if (name === 'ConditionalCheckFailedException') return true;
  if (name === 'TransactionCanceledException') {
    const reasons = (err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? [];
    return reasons.some((r) => r.Code === 'ConditionalCheckFailed');
  }
  return false;
}

function toFolder(item: Record<string, unknown>): FolderItem {
  return {
    projectId: afterHash(item.PK),
    folderId: afterHash(item.SK),
    name: String(item.name),
    parentId: item.parentId === undefined ? null : String(item.parentId),
    createdBy: String(item.createdBy),
    createdAt: String(item.createdAt),
  };
}

function toComment(item: Record<string, unknown>): CommentItem {
  return {
    fileId: afterHash(item.PK),
    commentId: String(item.commentId),
    versionNo: Number(item.versionNo),
    atSec: item.atSec === undefined ? null : Number(item.atSec),
    parentId: item.parentId === undefined ? null : String(item.parentId),
    body: String(item.body ?? ''),
    authorSub: String(item.authorSub),
    authorName: String(item.authorName ?? ''),
    mentions: Array.isArray(item.mentions) ? item.mentions.map(String) : [],
    createdAt: String(item.createdAt),
    editedAt: item.editedAt === undefined ? null : String(item.editedAt),
    deleted: item.deleted === true,
  };
}
