export interface AnswerWithUpdates<Answer, Update> {
  answer: Answer;
  updatesSinceRequest: Update[];
}

export class LiveUpdates<Update> {
  private readonly openRequests = new Set<Update[]>();

  record(update: Update): void {
    for (const updatesSinceRequest of this.openRequests) updatesSinceRequest.push(update);
  }

  async waitFor<Answer>(request: () => Promise<Answer>): Promise<AnswerWithUpdates<Answer, Update>> {
    const updatesSinceRequest: Update[] = [];
    this.openRequests.add(updatesSinceRequest);
    try {
      return { answer: await request(), updatesSinceRequest };
    } finally {
      this.openRequests.delete(updatesSinceRequest);
    }
  }
}

export function appendUnseen<Item>(loaded: readonly Item[], live: readonly Item[]): Item[] {
  const textsOf = (items: readonly Item[]) => items.map((item) => JSON.stringify(item));
  const loadedTexts = textsOf(loaded);
  const liveTexts = textsOf(live);
  const isAlreadyLoaded = (count: number) => liveTexts.slice(0, count).every((text, index) => text === loadedTexts[loadedTexts.length - count + index]);
  let seenCount = Math.min(loaded.length, live.length);
  while (!isAlreadyLoaded(seenCount)) seenCount -= 1;
  return [...loaded, ...live.slice(seenCount)];
}
