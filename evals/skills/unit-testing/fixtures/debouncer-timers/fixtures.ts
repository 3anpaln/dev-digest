export function createDebouncer<T>(deliver: (value: T) => void, delayMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel(): void {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  }

  function enqueue(value: T): void {
    cancel();
    timer = setTimeout(() => {
      timer = undefined;
      deliver(value);
    }, delayMs);
  }

  return { cancel, enqueue };
}
