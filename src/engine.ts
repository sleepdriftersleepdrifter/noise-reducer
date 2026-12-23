import type { Request, Response } from './protocol.ts';

type WithoutJob<T> = T extends Request ? Omit<T, 'job'> : never;

/** Talks to the processing worker. Only replies to the newest request get through. */
export class Engine {
  private worker!: Worker;
  private job = 0;
  private readonly onReply: (reply: Response) => void;
  private readonly onCrash: () => void;

  constructor(onReply: (reply: Response) => void, onCrash: () => void) {
    this.onReply = onReply;
    this.onCrash = onCrash;
    this.start();
  }

  private start() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }: MessageEvent<Response>) => {
      if (data.job === this.job) this.onReply(data);
    };
    this.worker.onerror = () => {
      // Usually out of memory. A fresh worker lets the user try another file.
      this.worker.terminate();
      this.start();
      this.onCrash();
    };
  }

  send(message: WithoutJob<Request>) {
    this.worker.postMessage({ ...message, job: ++this.job });
  }
}
