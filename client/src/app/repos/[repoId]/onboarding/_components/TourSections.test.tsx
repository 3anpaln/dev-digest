import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { OnboardingTour } from "@devdigest/shared";
import messages from "../../../../../../messages/en/onboardingTour.json";
import { TourSections } from "./TourSections";

const revision = "a".repeat(40);
const command = 'pnpm dev --filter "payments api"';
const tour: OnboardingTour = {
  version: 1, branch: "main", revision, partial: false, indexed_files: 2,
  sections: {
    architecture: { overview: '<img src=x onerror="alert(1)">', diagram: "flowchart LR\nclick f1 \"https://example.org\"" },
    critical_paths: [],
    setup: [{ command, description: "Run locally", source: { label: "Guide", path: "docs/local setup.md" } }],
    reading_path: [],
    first_tasks: [],
  },
  notices: { first_tasks: "No first tasks were verified." },
};

afterEach(() => vi.restoreAllMocks());

it("reveals the setup section, copies the exact command, and renders repository text inertly", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Clipboard unavailable"));
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  try {
    const { container } = render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ onboardingTour: messages }}>
        <TourSections tour={tour} repoName="acme/payments-api" />
      </NextIntlClientProvider>,
    );
    expect(screen.getByText(tour.sections.architecture.overview)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".mermaid")).toBeNull();
    const contents = screen.getByRole("navigation", { name: "On this page" });
    fireEvent.click(within(contents).getByRole("link", { name: "How to run locally" }));
    expect(screen.getByText("How to run locally", { selector: "h2" }).closest("summary")).toHaveFocus();
    const source = screen.getByRole("link", { name: "Open docs/local setup.md" });
    expect(source).toHaveAttribute("href", `https://github.com/acme/payments-api/blob/${revision}/docs/local%20setup.md`);
    const copy = screen.getByRole("button", { name: "Copy command" });
    fireEvent.click(copy);
    expect(await screen.findByText("Command copied.")).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(command);
    fireEvent.click(copy);
    expect(await screen.findByText("Could not copy the command.")).toBeInTheDocument();
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
    if (scrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scrollIntoView);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    window.history.replaceState(null, "", window.location.pathname);
  }
});
