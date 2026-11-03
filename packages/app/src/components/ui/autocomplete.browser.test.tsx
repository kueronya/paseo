import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Autocomplete } from "./autocomplete";

function noop() {}

it("shows command help once and keeps its argument hint in the selected row", () => {
  vi.stubGlobal("React", React);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        <Autocomplete
          options={[
            {
              id: "goal",
              label: "/goal",
              description: "Set a goal to keep pursuing",
              detail: "<objective>",
              kind: "command",
            },
          ]}
          selectedIndex={0}
          onSelect={noop}
        />,
      ),
    );
    expect(container.textContent?.match(/Set a goal to keep pursuing/g)).toHaveLength(1);
    expect(container.textContent?.match(/\/goal/g)).toHaveLength(1);
    expect(container.textContent?.match(/<objective>/g)).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
