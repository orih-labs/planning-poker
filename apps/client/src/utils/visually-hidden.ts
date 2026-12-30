/**
 * Keeps a live-region message out of the layout while leaving it readable to assistive tech.
 *
 * Shared by every polite status region so the three copies cannot drift apart.
 */
export const VISUALLY_HIDDEN = {
    clip: 'rect(0 0 0 0)',
    clipPath: 'inset(50%)',
    height: 1,
    left: 0,
    overflow: 'hidden',
    position: 'fixed',
    top: 0,
    whiteSpace: 'nowrap',
    width: 1,
} as const;
