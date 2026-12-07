import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { OnboardingAttempt, OnboardingPage } from "@devdigest/shared";
import onboardingTour from "../../../../../../messages/en/onboardingTour.json";
import shell from "../../../../../../messages/en/shell.json";
import { RepoProvider } from "@/lib/repo-context";
import { OnboardingView } from "./OnboardingView";

const routing = vi.hoisted(() => ({ pathname: "/repos/first/onboarding", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => routing.pathname,
  useRouter: () => ({ push: routing.push }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("keeps the saved tour through regeneration failure and switches repositories on the tour page", async () => {
  const revision = "a".repeat(40);
  const timestamp = "2026-12-07T12:00:00Z";
  const running: OnboardingAttempt = {
    id: "d836fc03-c678-41cc-bf12-be34bc756eb5", status: "running", queued_at: timestamp, finished_at: null,
  };
  let attempt: OnboardingAttempt | null = null;
  const first: OnboardingPage = {
    can_generate: true,
    readiness: "ready",
    current_revision: revision,
    attempt: null,
    saved: {
      status: "ready",
      generated_at: timestamp,
      tour: {
        version: 1, branch: "main", revision, indexed_files: 20, partial: false,
        sections: {
          architecture: { overview: "Saved architecture", diagram: null },
          critical_paths: [], setup: [], reading_path: [], first_tasks: [],
        },
        notices: {},
      },
    },
  };
  const repos = ["first", "second"].map((id) => ({
    id, owner: "acme", name: id, full_name: `acme/${id}`, default_branch: "main",
  }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    switch (new URL(url).pathname) {
      case "/repos": return Response.json(repos);
      case "/repos/first/onboarding": return Response.json({ ...first, attempt });
      case "/repos/first/onboarding/generate":
        attempt = running;
        return Response.json(attempt, { status: 202 });
      case "/repos/second/onboarding":
        return Response.json({ can_generate: false, readiness: "ready", current_revision: revision, attempt: null, saved: null });
      default: return Response.json([]);
    }
  }));

  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (repoId: string) => (
    <QueryClientProvider client={cache}>
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ onboardingTour, shell }}>
        <RepoProvider><OnboardingView key={repoId} repoId={repoId} /></RepoProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  const { rerender, container } = render(tree("first"));
  expect(await screen.findByText("Saved architecture")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
  expect(await screen.findByText("Generating the onboarding tour…")).toBeVisible();
  expect(screen.getByText("Saved architecture")).toBeVisible();

  attempt = { ...running, status: "failed", finished_at: timestamp };
  expect(await screen.findByRole("button", { name: "Retry generation" }, { timeout: 3_000 })).toBeEnabled();
  expect(screen.getByText("Saved architecture")).toBeVisible();

  const trigger = container.querySelector("aside .mono");
  if (!trigger) throw new Error("The repository switcher did not render");
  fireEvent.click(trigger);
  fireEvent.click(screen.getByText("acme/second"));
  expect(routing.push).toHaveBeenCalledWith("/repos/second/onboarding");
  routing.pathname = "/repos/second/onboarding";
  rerender(tree("second"));
  expect(await screen.findByText("A workspace owner or member can generate the tour.")).toBeVisible();
  expect(screen.queryByText("Saved architecture")).toBeNull();
  expect(screen.queryByRole("button", { name: "Generate onboarding tour" })).toBeNull();
});
