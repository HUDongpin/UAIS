import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { LoginPage } from "@/components/pages/login-page";
import { FirstLoginPage } from "@/components/pages/first-login-page";

vi.mock("@/components/providers/app-preferences", () => ({
  useAppPreferences: () => ({ locale: "zh-CN", toggleLocale: () => {} }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("credential form hydration", () => {
  it.each(["login", "first password"] as const)(
    "keeps the %s form inaccessible to native input and submit until React handles the form",
    async (kind) => {
      const login = kind === "login";
      const page = login ? (
        <LoginPage navigateAfterLogin={vi.fn()} />
      ) : (
        <FirstLoginPage />
      );
      const fetcher = vi.fn(async () => Response.json({}, { status: 401 }));
      vi.stubGlobal("fetch", fetcher);
      const container = document.createElement("div");
      document.body.appendChild(container);
      container.innerHTML = renderToString(page);

      const form = container.querySelector("form")!;
      const inputs = Array.from(form.querySelectorAll("input"));
      const submit = form.querySelector<HTMLButtonElement>(
        'button[type="submit"]',
      )!;
      const submits = vi.fn();
      form.addEventListener("submit", submits);

      expect(form.getAttribute("aria-busy")).toBe("true");
      expect(inputs).toHaveLength(2);
      for (const input of inputs) {
        expect(input.disabled).toBe(true);
        input.focus();
        expect(document.activeElement).not.toBe(input);
      }
      expect(submit.disabled).toBe(true);
      submit.click();
      expect(submits).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();

      render(page, { container, hydrate: true });
      await waitFor(() => expect(submit.disabled).toBe(false));
      expect(form.getAttribute("aria-busy")).toBe("false");
      expect(inputs.every((input) => !input.disabled)).toBe(true);
      fireEvent.change(inputs[0], {
        target: { value: login ? "qa-user" : "synthetic-first-pass" },
      });
      fireEvent.change(inputs[1], {
        target: { value: "synthetic-first-pass" },
      });

      // Native keyboard submission enters through the same cancelable submit
      // event as requestSubmit. No button click is needed for the React POST.
      act(() => form.requestSubmit());
      await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
      expect(submits).toHaveBeenCalledTimes(1);
      expect(submits.mock.calls[0][0].defaultPrevented).toBe(true);
      expect(fetcher).toHaveBeenCalledWith(
        login ? "/api/auth/app-session" : "/api/auth/first-password",
        expect.objectContaining({ method: "POST" }),
      );
    },
  );
});
