export function getLoginRedirect(destination: string | undefined, origin: string): string {
    if (!destination) {
        return '/';
    }
    try {
        const url = new URL(destination, origin);
        if (url.origin === origin && !url.pathname.startsWith('//')) {
            return url.pathname + url.search + url.hash;
        }
    } catch {
        // Malformed destinations use the same fallback as a missing redirect.
    }
    return '/';
}
