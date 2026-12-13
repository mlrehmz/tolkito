/** Keep only a possible delimiter prefix between frames. Never retain hidden prose. */
export function visibleContent() {
  let pending = "",
    hidden = false;
  return {
    push(chunk: string) {
      let output = "";
      for (const char of chunk) {
        pending += char;
        const marker = hidden ? "</think>" : "<think>";
        while (pending && !marker.startsWith(pending)) {
          if (!hidden) output += pending[0];
          pending = pending.slice(1);
        }
        if (pending === marker) {
          hidden = !hidden;
          pending = "";
        }
      }
      return output;
    },
    finish() {
      if (hidden) throw Error("Incomplete model response");
      return pending;
    },
  };
}
