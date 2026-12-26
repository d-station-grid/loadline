import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { User } from "firebase/auth";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { SettingsOut, UserOut } from "./api";
import App from "./App";
import { ApiError, getSettings, login } from "./lib/api";

const firebaseAuth = vi.hoisted(() => ({
  onAuthStateChanged: vi.fn(),
  signInAnonymously: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("firebase/auth", () => firebaseAuth);
vi.mock("./lib/firebase", () => ({ auth: {}, googleProvider: {} }));
vi.mock("./lib/api", async (importOriginal) => ({
  // ApiError は本物を使う。状態コードで文言を出し分けるため
  ApiError: (await importOriginal<typeof import("./lib/api")>()).ApiError,
  login: vi.fn(),
  getSettings: vi.fn(),
}));
// 設定ページは自分のテストで見る。ここではログインの流れだけ
vi.mock("./pages/SettingsPage", () => ({
  default: ({
    onDeleted,
    onOpenGuide,
  }: {
    onDeleted: () => void;
    onOpenGuide?: () => void;
  }) => (
    <>
      <button type="button" onClick={onDeleted}>
        settings
      </button>
      <button type="button" onClick={onOpenGuide}>
        open guide
      </button>
    </>
  ),
}));
vi.mock("./pages/OnboardingPage", () => ({
  default: ({ onOpenDashboard }: { onOpenDashboard: () => void }) => (
    <button type="button" onClick={onOpenDashboard}>
      onboarding
    </button>
  ),
}));
const workoutsPage = vi.hoisted(() => vi.fn());
vi.mock("./pages/WorkoutsPage", () => ({
  default: () => {
    workoutsPage();
    return <p>workouts</p>;
  },
}));
vi.mock("./pages/WorkoutPage", () => ({ default: () => <p>workout</p> }));
vi.mock("./pages/DashboardPage", () => ({
  default: ({
    onOpenSettings,
    onOpenWorkout,
  }: {
    onOpenSettings: () => void;
    onOpenWorkout: (id: number) => void;
  }) => (
    <>
      <button type="button" onClick={onOpenSettings}>
        dashboard
      </button>
      <button type="button" onClick={() => onOpenWorkout(1)}>
        open workout
      </button>
    </>
  ),
}));

/** Firebase からの通知を起こす。テストの途中でログインを起こすときにも使う。 */
let notify: (user: User | null) => void = () => {};

/** Firebase が復元するログイン状態を決める。null なら未ログイン。 */
function restoredUser(user: User | null) {
  firebaseAuth.onAuthStateChanged.mockImplementation(
    (_auth: unknown, next: (user: User | null) => void) => {
      notify = next;
      next(user);
      return () => {};
    },
  );
}

const taro = {
  displayName: "Taro",
  email: "taro@example.com",
  getIdToken: async () => "token",
} as unknown as User;

afterEach(() => {
  // navigator.language を差し替えたテストのあとに戻す
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** 設定の返事。last_received_at だけ変える。既定は、もうデータが届いている人 */
function settingsWith(lastReceivedAt: string | null): SettingsOut {
  return {
    max_heart_rate: 180,
    resting_heart_rate: 50,
    zone_boundary_1: 144,
    zone_boundary_2: 162,
    timezone: "Asia/Tokyo",
    review_weekday: 0,
    send_notes_to_ai: true,
    language: "en",
    ingest_token_last_four: "abcd",
    last_received_at: lastReceivedAt,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VITE_GOOGLE_SIGN_IN_ENABLED", "true");
  vi.mocked(getSettings).mockResolvedValue(
    settingsWith("2026-11-17T09:00:00Z"),
  );
  // Google のポップアップが通ると、Firebase はログイン済みの通知を出す
  firebaseAuth.signInWithPopup.mockImplementation(async () => {
    notify(taro);
    return { user: taro };
  });
  // ログアウトが済むと、Firebase は null の通知を出す
  firebaseAuth.signOut.mockImplementation(async () => {
    notify(null);
  });
});

test("未ログインならログインのボタンが出る", () => {
  restoredUser(null);
  render(<App />);
  expect(
    screen.getByRole("button", { name: "Sign in with Google" }),
  ).toBeInTheDocument();
});

test("Google でのログインを止めている間は、ボタンを押せず、ゲストでは試せる", () => {
  vi.stubEnv("VITE_GOOGLE_SIGN_IN_ENABLED", "");
  restoredUser(null);
  render(<App />);

  const signIn = screen.getByRole("button", { name: "Sign in with Google" });
  expect(signIn).toBeDisabled();
  expect(signIn).toHaveAccessibleDescription(
    "Google sign-in is paused for now.",
  );
  fireEvent.click(signIn);
  expect(firebaseAuth.signInWithPopup).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Try as a guest" })).toBeEnabled();
  // ログアウトした人は設定に入れないので、削除の約束に条件を添える
  expect(
    screen.getByText(/only people who are already signed in can delete/),
  ).toBeInTheDocument();
});

test.each([
  ["503", new ApiError(503)],
  ["429", new ApiError(429)],
  ["通信の失敗", new TypeError("Failed to fetch")],
])(
  "Google でのログインを止めている間は、復元で %s になってもログアウトせず、やり直せる",
  async (_name, error) => {
    vi.stubEnv("VITE_GOOGLE_SIGN_IN_ENABLED", "");
    restoredUser(taro);
    vi.mocked(login).mockRejectedValueOnce(error).mockResolvedValueOnce({
      id: 1,
      email: "taro@example.com",
      language: "en",
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't load your account. Please try again.",
    );
    expect(firebaseAuth.signOut).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(
      await screen.findByRole("button", { name: "Log out" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(firebaseAuth.signOut).not.toHaveBeenCalled();
  },
);

test("ログアウトの通知と同時に再試行を押しても、前の人の画面に戻らない", async () => {
  vi.stubEnv("VITE_GOOGLE_SIGN_IN_ENABLED", "");
  restoredUser(taro);
  vi.mocked(login).mockRejectedValueOnce(new ApiError(503)).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);
  const retry = await screen.findByRole("button", { name: "Retry" });

  // 別のタブでログアウトした通知が来て、ボタンが画面から消える前に押す
  await act(async () => {
    notify(null);
    fireEvent.click(retry);
  });

  expect(
    screen.getByRole("button", { name: "Sign in with Google" }),
  ).toBeInTheDocument();
  expect(login).toHaveBeenCalledTimes(1);
});

test("Google でのログインを止めている間も、api が 401 ならログアウトする", async () => {
  vi.stubEnv("VITE_GOOGLE_SIGN_IN_ENABLED", "");
  restoredUser(taro);
  vi.mocked(login).mockRejectedValue(new ApiError(401));
  render(<App />);

  expect(
    await screen.findByRole("button", { name: "Sign in with Google" }),
  ).toBeDisabled();
  expect(firebaseAuth.signOut).toHaveBeenCalledTimes(1);
});

test("Google でのログインを止めている間も、ログイン済みの人はそのまま使える", async () => {
  vi.stubEnv("VITE_GOOGLE_SIGN_IN_ENABLED", "");
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);

  expect(
    await screen.findByRole("button", { name: "Log out" }),
  ).toBeInTheDocument();
  expect(firebaseAuth.signOut).not.toHaveBeenCalled();
});

test("復元した利用者を api に登録してから、ログイン後のヘッダーが出る", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);

  expect(
    await screen.findByRole("button", { name: "Log out" }),
  ).toBeInTheDocument();
  expect(login).toHaveBeenCalledWith("token");
  // ゲストでなければ、見るだけの案内は出さない
  expect(
    screen.queryByText(/Viewing demo data as a guest/),
  ).not.toBeInTheDocument();
});

test("ヘッダーは今の画面に印を付け、詳細を開いている間は Workouts に付ける", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);
  const nav = await screen.findByRole("navigation", { name: "Main" });
  const item = (name: string) => within(nav).getByRole("button", { name });

  expect(item("Dashboard")).toHaveAttribute("aria-current", "page");
  expect(item("Workouts")).not.toHaveAttribute("aria-current");

  fireEvent.click(item("Settings"));
  expect(item("Settings")).toHaveAttribute("aria-current", "page");
  expect(item("Dashboard")).not.toHaveAttribute("aria-current");

  // ダッシュボードの Recent workouts から詳細を開く
  fireEvent.click(item("Dashboard"));
  fireEvent.click(screen.getByRole("button", { name: "open workout" }));
  expect(screen.getByText("workout")).toBeInTheDocument();
  expect(item("Workouts")).toHaveAttribute("aria-current", "page");
});

test("Log out を押すとログアウトして、ログイン前の画面に戻る", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);

  const logOut = await screen.findByRole("button", { name: "Log out" });
  await act(async () => {
    fireEvent.click(logOut);
  });

  expect(firebaseAuth.signOut).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("button", { name: "Sign in with Google" }),
  ).toBeInTheDocument();
});

test("ボタンを押すと Google でログインし、api に登録してから名前が出る", async () => {
  restoredUser(null);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);

  fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));

  expect(
    await screen.findByRole("button", { name: "Log out" }),
  ).toBeInTheDocument();
  expect(login).toHaveBeenCalledWith("token");
  expect(firebaseAuth.signOut).not.toHaveBeenCalled();
});

test("api で失敗したらログアウトしてエラーを出す", async () => {
  restoredUser(null);
  vi.mocked(login).mockRejectedValue(new Error("API returned 500"));
  render(<App />);

  fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "API returned 500",
  );
  expect(firebaseAuth.signOut).toHaveBeenCalled();
  expect(
    screen.queryByRole("navigation", { name: "Main" }),
  ).not.toBeInTheDocument();
});

test("api の応答待ちの間にログアウトされたら、古い処理は画面を戻さない", async () => {
  let finishLogin: (user: UserOut) => void = () => {};
  vi.mocked(login).mockImplementation(
    () => new Promise<UserOut>((resolve) => (finishLogin = resolve)),
  );
  restoredUser(taro);
  render(<App />);

  // 応答を待っている間に、別タブのログアウトで null の通知が来る
  await act(async () => {
    notify(null);
  });
  expect(
    screen.getByRole("button", { name: "Sign in with Google" }),
  ).toBeInTheDocument();

  // そのあとで api が成功しても、ログイン済みには戻らない
  await act(async () => {
    finishLogin({ id: 1, email: "taro@example.com", language: "en" });
  });
  expect(
    screen.queryByRole("navigation", { name: "Main" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Sign in with Google" }),
  ).toBeInTheDocument();
});

test("ログイン後の最初の画面はダッシュボードで、ヘッダーから移れる", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);

  expect(
    await screen.findByRole("button", { name: "dashboard" }),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Workouts" }));
  expect(
    screen.queryByRole("button", { name: "dashboard" }),
  ).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Dashboard" }));
  expect(screen.getByRole("button", { name: "dashboard" })).toBeInTheDocument();
});

test("ダッシュボードから設定の画面を開ける", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: "dashboard" }));

  expect(screen.getByRole("button", { name: "settings" })).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "dashboard" }),
  ).not.toBeInTheDocument();
});

test("アカウントを消せたら、ほかの画面を描かずにログアウトし、ログイン前の画面に戻る", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  workoutsPage.mockClear();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "settings" }));
  });

  expect(firebaseAuth.signOut).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("button", { name: "Sign in with Google" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("navigation", { name: "Main" }),
  ).not.toBeInTheDocument();
  // 消したあとに api を呼ぶ画面を描き直さない
  expect(workoutsPage).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "dashboard" }),
  ).not.toBeInTheDocument();
  expect(login).toHaveBeenCalledTimes(1);
});

test("消したあとにもう一度ログインすると、ダッシュボードから始まる", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "settings" }));
  });

  fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));

  expect(
    await screen.findByRole("button", { name: "dashboard" }),
  ).toBeInTheDocument();
});

test("ログアウトが終わるまでは、ログイン画面もページも出さない", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  let finishSignOut: () => void = () => {};
  firebaseAuth.signOut.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishSignOut = () => {
          notify(null);
          resolve();
        };
      }),
  );
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  workoutsPage.mockClear();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "settings" }));
  });

  expect(screen.getByText("Logging out…")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Sign in with Google" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("navigation", { name: "Main" }),
  ).not.toBeInTheDocument();
  expect(workoutsPage).not.toHaveBeenCalled();

  await act(async () => {
    finishSignOut();
  });

  expect(
    screen.getByRole("button", { name: "Sign in with Google" }),
  ).toBeInTheDocument();
  expect(workoutsPage).not.toHaveBeenCalled();
});

test("消したあとのログアウトに失敗したら、やり直せる", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  firebaseAuth.signOut.mockRejectedValueOnce(new Error("network"));
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  workoutsPage.mockClear();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "settings" }));
  });

  expect(screen.getByRole("alert")).toHaveTextContent(
    "Couldn't log out. Please try again.",
  );
  expect(
    screen.queryByRole("navigation", { name: "Main" }),
  ).not.toBeInTheDocument();
  expect(workoutsPage).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
  });

  expect(firebaseAuth.signOut).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole("button", { name: "Sign in with Google" }),
  ).toBeInTheDocument();
});

const guest = {
  displayName: null,
  email: null,
  isAnonymous: true,
  getIdToken: async () => "guest-token",
} as unknown as User;

test("ゲストで試すと匿名でログインし、見るだけの案内が出る", async () => {
  restoredUser(null);
  firebaseAuth.signInAnonymously.mockImplementation(async () => {
    notify(guest);
    return { user: guest };
  });
  vi.mocked(login).mockResolvedValue({
    id: 9,
    email: "demo@loadline.invalid",
    language: "en",
  });
  render(<App />);

  fireEvent.click(screen.getByRole("button", { name: "Try as a guest" }));

  expect(
    await screen.findByText(/Viewing demo data as a guest/),
  ).toBeInTheDocument();
  expect(firebaseAuth.signInAnonymously).toHaveBeenCalled();
  expect(login).toHaveBeenCalledWith("guest-token");
});

test("デモデータがない環境では、ゲストに使えないと出してログアウトする", async () => {
  restoredUser(null);
  firebaseAuth.signInAnonymously.mockImplementation(async () => {
    notify(guest);
    return { user: guest };
  });
  vi.mocked(login).mockRejectedValue(new ApiError(503));
  render(<App />);

  fireEvent.click(screen.getByRole("button", { name: "Try as a guest" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Guest mode isn't available right now.",
  );
  expect(firebaseAuth.signOut).toHaveBeenCalled();
});

test("Google のログインで api が 503 でも、ゲストの文言にはしない", async () => {
  restoredUser(null);
  vi.mocked(login).mockRejectedValue(new ApiError(503));
  render(<App />);

  fireEvent.click(screen.getByRole("button", { name: "Sign in with Google" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("API returned 503");
  expect(alert).not.toHaveTextContent("Guest mode");
});

test("ログインの応答の言語が日本語なら、ヘッダーを日本語で出す", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "ja",
  });
  render(<App />);

  expect(
    await screen.findByRole("button", { name: "ログアウト" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "ダッシュボード" }),
  ).toBeInTheDocument();
});

test("ログイン前は、ブラウザの言語が日本語なら日本語で出す", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("ja-JP");
  restoredUser(null);
  render(<App />);

  expect(
    await screen.findByRole("button", { name: "Google でログイン" }),
  ).toBeInTheDocument();
});

test("日本語のブラウザでゲストに入ると、デモの言語（英語）ではなく日本語のまま出す", async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("ja-JP");
  restoredUser(null);
  firebaseAuth.signInAnonymously.mockImplementation(async () => {
    notify(guest);
    return { user: guest };
  });
  vi.mocked(login).mockResolvedValue({
    id: 9,
    email: "demo@loadline.invalid",
    language: "en",
  });
  render(<App />);

  fireEvent.click(screen.getByRole("button", { name: "ゲストで試す" }));

  expect(
    await screen.findByText(/ゲストとしてデモデータを表示しています/),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "ログアウト" }),
  ).toBeInTheDocument();
});

test("まだデータが届いていなければ、ログイン後に導入の案内を出し、あとでダッシュボードへ移れる", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  vi.mocked(getSettings).mockResolvedValue(settingsWith(null));
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: "onboarding" }));

  expect(screen.getByRole("button", { name: "dashboard" })).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "onboarding" }),
  ).not.toBeInTheDocument();
});

test("案内を閉じたあとも、設定の画面から開き直せる", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  render(<App />);

  await screen.findByRole("button", { name: "dashboard" });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(screen.getByRole("button", { name: "open guide" }));

  expect(
    screen.getByRole("button", { name: "onboarding" }),
  ).toBeInTheDocument();
});

test("設定を読めなければ、案内で止めずにダッシュボードを出す", async () => {
  restoredUser(taro);
  vi.mocked(login).mockResolvedValue({
    id: 1,
    email: "taro@example.com",
    language: "en",
  });
  vi.mocked(getSettings).mockRejectedValue(new ApiError(500));
  render(<App />);

  expect(
    await screen.findByRole("button", { name: "dashboard" }),
  ).toBeInTheDocument();
});

test("ゲストには案内を出さず、設定も読まない", async () => {
  restoredUser(null);
  firebaseAuth.signInAnonymously.mockImplementation(async () => {
    notify(guest);
    return { user: guest };
  });
  vi.mocked(login).mockResolvedValue({
    id: 9,
    email: "demo@loadline.invalid",
    language: "en",
  });
  vi.mocked(getSettings).mockResolvedValue(settingsWith(null));
  render(<App />);

  fireEvent.click(screen.getByRole("button", { name: "Try as a guest" }));

  expect(
    await screen.findByRole("button", { name: "dashboard" }),
  ).toBeInTheDocument();
  expect(getSettings).not.toHaveBeenCalled();
});
