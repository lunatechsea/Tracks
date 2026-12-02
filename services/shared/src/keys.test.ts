import { describe, expect, it } from 'vitest';
import { keys, objectKeys, padVersion, queries, safeFileName } from './keys.ts';

describe('keys', () => {
  it('builds membership keys with the GSI1 inverse', () => {
    expect(keys.membership('g1', 'u1')).toEqual({
      PK: 'PROJECT#g1',
      SK: 'MEMBER#u1',
      GSI1PK: 'USER#u1',
      GSI1SK: 'PROJECT#g1',
    });
  });

  it('zero-pads version sort keys so they sort numerically', () => {
    const sks = [10, 2, 1].map((n) => keys.version('t1', n).SK).sort();
    expect(sks).toEqual(['VER#000001', 'VER#000002', 'VER#000010']);
  });


  it('indexes project META under PROJECTS so admins can list every project', () => {
    expect(keys.projectIndex('p1')).toEqual({ GSI1PK: 'PROJECTS', GSI1SK: 'PROJECT#p1' });
    expect(queries.allProjects()).toEqual({ indexName: 'GSI1', GSI1PK: 'PROJECTS' });
  });

  it('lists projects for a user through GSI1', () => {
    expect(queries.projectsForUser('u1')).toEqual({ indexName: 'GSI1', GSI1PK: 'USER#u1' });
  });
});

describe('padVersion', () => {
  it.each([0, -1, 1.5, 1_000_000])('rejects %s', (n) => {
    expect(() => padVersion(n)).toThrow(RangeError);
  });
});

describe('objectKeys', () => {
  it('puts originals under originals/{project}/{file}/{version}/', () => {
    expect(objectKeys.original('p1', 't1', 3, 'Mix v2 (final).wav')).toBe('originals/p1/t1/3/Mix_v2_final.wav');
  });

  it.each([
    ['caf\u00e9 d\u00e9mo.flac', 'cafe_demo.flac'],
    ['../../etc/passwd', 'etc_passwd'],
    ['.hidden.wav', 'hidden.wav'],
    ['???.mp3', 'file.mp3'],
    [`${'a'.repeat(150)}.aiff`, `${'a'.repeat(95)}.aiff`],
  ])('makes %s safe for a key', (input, expected) => {
    expect(safeFileName(input)).toBe(expected);
  });
});
