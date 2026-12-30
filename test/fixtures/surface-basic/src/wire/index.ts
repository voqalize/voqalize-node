export const Color = { RED: 'red', DARK_BLUE: 'dark-blue' } as const
/** One of the colours. */
export type Color = (typeof Color)[keyof typeof Color]

/** Exported from two entry points; `./extra` is not where it lives. */
export class Codec {
  decode(data: Uint8Array): Color {
    return data.length > 0 ? Color.RED : Color.DARK_BLUE
  }
}
