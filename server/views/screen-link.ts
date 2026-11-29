export const SCREEN_LINK = '[?&](chat|group|terminal|job)=|[?&]screen=studio(&|#|$)|#(terminal|queue)$'

export const opensScreen = (url: { search: string; hash: string }): boolean => new RegExp(SCREEN_LINK).test(url.search + url.hash)
