import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { FindingRecord } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/prReview.json";
import { FindingCard } from "./FindingCard";

afterEach(cleanup);

const FINDING: FindingRecord = {
  id: "f1",
  severity: "CRITICAL",
  category: "security",
  title: "Hardcoded Stripe secret key",
  file: "src/config.ts",
  start_line: 11,
  end_line: 11,
  rationale: "A **live** Stripe key is committed in source.",
  suggestion: "Move the key to an environment variable.",
  confidence: 0.95,
  kind: "finding",
  trifecta_components: null,
  evidence: null,
  review_id: "r1",
  accepted_at: null,
  dismissed_at: null,
};

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("FindingCard (smoke, both themes)", () => {
  (["dark", "light"] as const).forEach((theme) => {
    it(`renders severity + file:line + rationale in ${theme}`, () => {
      renderWithIntl(
        <div data-theme={theme}>
          <FindingCard f={FINDING} defaultExpanded onAction={() => {}} />
        </div>,
      );
      expect(screen.getByText("Hardcoded Stripe secret key")).toBeInTheDocument();
      expect(screen.getByText("src/config.ts:11")).toBeInTheDocument();
      // category label is shown alongside the severity badge
      expect(screen.getByText("security")).toBeInTheDocument();
    });
  });

  it("fires accept/dismiss actions", () => {
    const onAction = vi.fn();
    renderWithIntl(<FindingCard f={FINDING} defaultExpanded onAction={onAction} />);
    fireEvent.click(screen.getByText("Accept"));
    expect(onAction).toHaveBeenCalledWith("accept");
    fireEvent.click(screen.getByText("Dismiss"));
    expect(onAction).toHaveBeenCalledWith("dismiss");
  });

  it.each([
    { accepted_at: "2026-12-14", dismissed_at: null, eligible: true, shown: true },
    { accepted_at: null, dismissed_at: "2026-12-14", eligible: true, shown: true },
    { accepted_at: null, dismissed_at: null, eligible: true, shown: false },
    { accepted_at: "2026-12-14", dismissed_at: null, eligible: false, shown: false },
  ])("offers conversion only with a disposition and an eligible source agent ($shown)", ({
    accepted_at, dismissed_at, eligible, shown,
  }) => {
    renderWithIntl(<FindingCard f={{ ...FINDING, accepted_at, dismissed_at }} defaultExpanded evalEligible={eligible} />);
    expect(Boolean(screen.queryByRole("button", { name: "Turn into eval case" }))).toBe(shown);
  });

  it("updates focus without conflicting border styles", () => {
    const error = vi.spyOn(console, "error");
    const card = (focused: boolean) => (
      <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
        <FindingCard f={FINDING} focused={focused} onAction={() => {}} />
      </NextIntlClientProvider>
    );
    try {
      const { container, rerender } = render(card(false));
      const element = container.querySelector<HTMLElement>("[data-finding-id=f1]")!;
      const left = element.style.borderLeft;
      rerender(card(true));
      expect(element.style.boxShadow).not.toBe("none");
      expect(element.style.borderLeft).toBe(left);
      rerender(card(false));
      expect(element.style.boxShadow).toBe("none");
      expect(element.style.borderLeft).toBe(left);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
