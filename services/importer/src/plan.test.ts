import { describe, expect, it } from 'vitest';
import { folderName, isJunk, planImport, titleFor, type DiskFile } from './plan.ts';

const f = (path: string[], name: string, size = 100): DiskFile => ({ path, name, size, abs: `/x/${[...path, name].join('/')}` });

describe('planImport', () => {
  const disk = [
    f([], 'Loose take.wav'),
    f(['Anthem'], 'Anthem_DEMO.wav'),
    f(['Anthem'], 'GUITAR - Anthem.m4a'),
    f(['Anthem', 'Mixes'], 'mix 2.MP3'),
    f(['Anthem'], 'notes.txt'),
    f(['AlbumArt'], 'cover.jpg'),
    f(['Older Tracks'], 'empty.wav', 0),
    f(['Older Tracks'], 'huge.wav', 6 * 1024 ** 3),
    f(['Ballad'], 'Ballad_MIX.wav'),
  ];

  it('creates missing folders parents-first and uploads audio, skipping the rest with reasons', () => {
    const plan = planImport(disk, { folders: [], files: [] }, null);
    expect(plan.folders).toEqual([['Anthem'], ['Ballad'], ['Anthem', 'Mixes']]);
    expect(plan.uploads.map((u) => [u.folderPath.join('/'), u.title])).toEqual([
      ['Anthem', 'Anthem_DEMO'],
      ['Anthem', 'GUITAR - Anthem'],
      ['Anthem/Mixes', 'mix 2'],
      ['Ballad', 'Ballad_MIX'],
      ['', 'Loose take'],
    ]);
    expect(plan.skipped.map((s) => [s.file.name, s.reason])).toEqual([
      ['notes.txt', ".txt isn't audio or ZIP"],
      ['cover.jpg', ".jpg isn't audio or ZIP"],
      ['empty.wav', 'empty'],
      ['huge.wav', 'over 5 GB'],
    ]);
  });

  it('reuses existing folders (ignoring case) and skips files already there, so re-runs resume', () => {
    const tree = {
      folders: [{ folderId: 'b', name: 'anthem', parentId: null }],
      files: [{ fileId: 'x', title: 'anthem_demo', folderId: 'b' }],
    };
    const plan = planImport(disk, tree, null);
    expect(plan.folders).toEqual([['Ballad'], ['Anthem', 'Mixes']]);
    expect(plan.existing.map((e) => e.name)).toEqual(['Anthem_DEMO.wav']);
    expect(plan.uploads).toHaveLength(4);
  });

  it('plans relative to an --into folder', () => {
    const tree = { folders: [{ folderId: 'imp', name: 'Boombox', parentId: null }], files: [] };
    const plan = planImport([f(['Anthem'], 'a.wav')], tree, 'imp');
    expect(plan.folders).toEqual([['Anthem']]);
  });
});

describe('names', () => {
  it.each([
    ['.DS_Store', true],
    ['__MACOSX', true],
    ['Anthem', false],
  ])('treats %s as junk: %s', (name, junk) => {
    expect(isJunk(name)).toBe(junk);
  });

  it('cleans folder names and titles', () => {
    expect(folderName('AC/DC')).toBe('AC-DC');
    expect(folderName('  ')).toBe('Untitled');
    expect(titleFor('Take 1.final.wav')).toBe('Take 1.final');
  });
});
