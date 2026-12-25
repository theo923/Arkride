export const WEB = typeof location !== 'undefined' && location.protocol === 'https:';
export const MAC = navigator.userAgent.includes('Mac');
export const WINDOWS = navigator.userAgent.includes('Windows');
