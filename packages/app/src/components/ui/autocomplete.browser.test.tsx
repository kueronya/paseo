import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Autocomplete, type AutocompleteOption } from "./autocomplete";

function noop() {}

const options: AutocompleteOption[] = [
  {
    id: "goal",
    label: "/goal",
    description: "Set a goal to keep pursuing",
    argumentHint: "<objective>",
    icon: "command",
  },
];

it("shows command help and its argument hint once on desktop", () => {
  vi.stubGlobal("React", React);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() => root.render(<Autocomplete options={options} selectedIndex={0} onSelect={noop} />));
    expect(container.textContent?.match(/Set a goal to keep pursuing/g)).toHaveLength(1);
    expect(container.textContent?.match(/\/goal/g)).toHaveLength(1);
    expect(container.textContent?.match(/<objective>/g)).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
