import type { Directory } from './directory.ts';
import type { Media } from './media.ts';
import type { Notifier } from './notifier.ts';
import type { Signer } from './signer.ts';
import type { Store } from './store.ts';

/** What handlers need from the outside world; tests pass fakes. */
export type Deps = {
  store: Store;
  media: Media;
  signer: Signer;
  directory: Directory;
  notifier: Notifier;
  /** Public SPA host, for links in emails. */
  siteHost: string;
};
