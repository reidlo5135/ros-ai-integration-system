/** Waits for the promise, but not longer than ms. Leaves no timer that keeps the process alive. */
export async function within<T, F>(promise: Promise<T>, ms: number, late: () => F): Promise<T | F> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<F>((resolve, reject) => {
        timer = setTimeout(() => {
            try {
                resolve(late());
            } catch (error) {
                reject(error as Error);
            }
        }, ms);
    });
    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
}
