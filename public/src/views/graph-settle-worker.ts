import { settle, type SettleRequest } from './graph-physics.js';

// A module worker has its own global message scope and never touches the DOM.
self.onmessage = (event: MessageEvent<SettleRequest>) => { self.postMessage(settle(event.data)); };
