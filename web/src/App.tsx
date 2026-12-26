import {
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import { useEffect, useRef, useState } from "react";

import type { Language } from "./api";
import {
  browserLanguage,
  I18nProvider,
  messagesFor,
  type Messages,
} from "./i18n";
import { ApiError, getSettings, login } from "./lib/api";
import { resetLanguageSave } from "./lib/languageSave";
import { auth, googleProvider } from "./lib/firebase";
import { googleSignInEnabled } from "./lib/googleSignIn";
import Landing from "./components/Landing";
import DashboardPage from "./pages/DashboardPage";
import OnboardingPage from "./pages/OnboardingPage";
import SettingsPage from "./pages/SettingsPage";
import WorkoutPage from "./pages/WorkoutPage";
import WorkoutsPage from "./pages/WorkoutsPage";

function errorMessage(e: unknown, m: Messages): string {
  return e instanceof Error ? e.message : m.app.signInFailed;
}

/** ログインで api に断られたときの文言。ゲストはデモデータを見るので、
 * まだ入れていない環境では 503 になる。Google のログインの 503 はほかの失敗と同じに扱う */
function loginErrorMessage(e: unknown, guest: boolean, m: Messages): string {
  if (guest && e instanceof ApiError && e.status === 503) {
    return m.app.guestUnavailable;
  }
  return errorMessage(e, m);
}

/**
 * api で失敗しても、ログイン状態を残すか。Google でのログインを止めている間にログアウトすると、
 * 入り直せない。api が本人と認めなかった（401）ときのほかは残して、やり直せるようにする
 */
function keepsSession(e: unknown, guest: boolean): boolean {
  const rejected = e instanceof ApiError && e.status === 401;
  return !guest && !googleSignInEnabled() && !rejected;
}

// ログイン済みの画面。ルーティングのライブラリは入れず、state で切り替える
type View =
  | { name: "dashboard" }
  | { name: "onboarding" }
  | { name: "workouts" }
  | { name: "workout"; id: number }
  | { name: "settings" };

/**
 * ログインした直後の画面。まだ一度もデータが届いていなければ、導入の案内を出す。
 * 設定を読めなかったときは、案内で止めずにダッシュボードを出す（案内は設定の画面から開ける）
 */
async function firstView(idToken: string): Promise<View> {
  try {
    const s = await getSettings(idToken);
    return { name: s.last_received_at == null ? "onboarding" : "dashboard" };
  } catch {
    return { name: "dashboard" };
  }
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [view, setView] = useState<View>({ name: "dashboard" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 画面の言語。ログイン前はブラウザの言語、ログイン後は利用者の設定（ログインの応答）
  const [language, setLanguage] = useState<Language>(browserLanguage);
  const m = messagesFor(language);
  // アカウントを消したあとのログアウト。終わるまでどのページも描かず、api を呼ばせない
  const [signingOut, setSigningOut] = useState<"pending" | "failed" | null>(
    null,
  );
  // ログイン状態を残したまま api で失敗したときの、やり直し。なければ null
  const [retry, setRetry] = useState<(() => void) | null>(null);
  // Firebase の通知の連番。api の応答を待つ間に次の通知が来たら、古い処理は状態を触らない
  const latest = useRef(0);

  useEffect(() => {
    // Firebase がログイン状態を通知するたびに呼ばれる。初回ログインも再読み込みの復元も同じ経路
    const enter = async (next: User | null) => {
      const seq = ++latest.current;
      const isLatest = () => seq === latest.current;
      // 前のログインで送った言語の保存の返事を、この先の画面に反映しない
      resetLanguageSave();
      setRetry(null);

      if (next === null) {
        setUser(null);
        setLanguage(browserLanguage());
        setSigningOut(null);
        setLoading(false);
        return;
      }
      try {
        // api に行があることを確かめてから、ログイン済みにする
        const me = await login(await next.getIdToken());
        const first: View = next.isAnonymous
          ? { name: "dashboard" }
          : await firstView(await next.getIdToken());
        if (isLatest()) {
          // ゲストは設定を変えられないので、ブラウザの言語を使い続ける。api も同じ決め方の
          // 言語（X-Guest-Language）でデモの利用者を選ぶ。その言語のデモがまだなければ
          // 英語のデモが返るが、画面はブラウザの言語のまま
          setLanguage(next.isAnonymous ? browserLanguage() : me.language);
          setView(first);
          setUser(next);
        }
      } catch (e) {
        if (isLatest() && keepsSession(e, next.isAnonymous)) {
          setRetry(() => () => {
            // 押す前に次の通知（別のタブでのログアウトなど）が来ていたら、前の人では入らない
            if (!isLatest()) {
              return;
            }
            setLoading(true);
            void enter(next);
          });
        } else if (isLatest()) {
          setError(
            loginErrorMessage(
              e,
              next.isAnonymous,
              messagesFor(browserLanguage()),
            ),
          );
          await signOut(auth); // null の通知が来て、未ログインの画面に戻る
        }
      } finally {
        if (isLatest()) {
          setLoading(false);
        }
      }
    };
    const unsubscribe = onAuthStateChanged(auth, enter);
    return () => {
      latest.current += 1;
      unsubscribe();
    };
  }, []);

  async function handleSignIn() {
    setError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (e) {
      setError(errorMessage(e, m));
    }
  }

  /** ゲストは Firebase の匿名ログイン。api はデモの利用者として扱い、見るだけにする */
  async function handleGuest() {
    setError(null);
    try {
      await signInAnonymously(auth);
    } catch (e) {
      setError(errorMessage(e, m));
    }
  }

  async function signOutAfterDelete() {
    setSigningOut("pending");
    try {
      await signOut(auth);
    } catch {
      setSigningOut("failed");
      return;
    }
    // ふつうは null の通知で戻る。通知を待たずにここでも戻す
    setUser(null);
    setSigningOut(null);
  }

  function handleDeleted() {
    // 古い ID トークンはまだ期限内なので、隠した一覧も含めてページを外してから抜ける
    latest.current += 1;
    setView({ name: "dashboard" });
    void signOutAfterDelete();
  }

  if (loading) {
    return <p className="app-loading">{m.common.loading}</p>;
  }

  if (signingOut) {
    return (
      <main className="app-main">
        <h1 className="logo">
          load<span>line</span>
        </h1>
        {signingOut === "pending" ? (
          <p>{m.app.loggingOut}</p>
        ) : (
          <>
            <p role="alert">{m.app.logoutFailed}</p>
            <button type="button" onClick={signOutAfterDelete}>
              {m.app.logOut}
            </button>
          </>
        )}
      </main>
    );
  }

  if (retry) {
    return (
      <main className="app-main">
        <h1 className="logo">
          load<span>line</span>
        </h1>
        <p role="alert">{m.app.restoreFailed}</p>
        <button type="button" onClick={retry}>
          {m.common.retry}
        </button>
      </main>
    );
  }

  if (!user) {
    return (
      <I18nProvider language={language} setLanguage={setLanguage}>
        <Landing onSignIn={handleSignIn} onGuest={handleGuest} error={error} />
      </I18nProvider>
    );
  }

  // ヘッダーで下線を引く項目。詳細は一覧の中の画面なので Workouts に引く
  const current = view.name === "workout" ? "workouts" : view.name;
  const navItems: { view: View; label: string }[] = [
    { view: { name: "dashboard" }, label: m.app.nav.dashboard },
    { view: { name: "workouts" }, label: m.app.nav.workouts },
    { view: { name: "settings" }, label: m.app.nav.settings },
  ];

  return (
    <I18nProvider language={language} setLanguage={setLanguage}>
      <header className="app-header">
        <div className="app-header-inner">
          <h1 className="logo">
            load<span>line</span>
          </h1>
          <nav aria-label={m.app.navLabel} className="app-nav">
            {navItems.map((item) => (
              <button
                key={item.view.name}
                type="button"
                aria-current={current === item.view.name ? "page" : undefined}
                onClick={() => setView(item.view)}
              >
                {item.label}
              </button>
            ))}
            <button
              type="button"
              className="button-outline"
              onClick={() => signOut(auth)}
            >
              {m.app.logOut}
            </button>
          </nav>
        </div>
      </header>
      {user.isAnonymous && <p className="guest-banner">{m.app.guestBanner}</p>}
      <main className="app-main">
        {/* ダッシュボードは隠さずに外す。隠した要素の中では ECharts が幅 0 で描いてしまうため */}
        {view.name === "dashboard" && (
          <DashboardPage
            user={user}
            onOpenSettings={() => setView({ name: "settings" })}
            onOpenWorkouts={() => setView({ name: "workouts" })}
            onOpenWorkout={(id) => setView({ name: "workout", id })}
          />
        )}
        {/* 一覧はマウントしたまま隠す。詳細から戻ったときに期間と Load more の続きを残すため */}
        <div hidden={view.name !== "workouts"}>
          <WorkoutsPage
            user={user}
            onSelect={(id) => setView({ name: "workout", id })}
          />
        </div>
        {view.name === "workout" && (
          <WorkoutPage
            user={user}
            workoutId={view.id}
            onBack={() => setView({ name: "workouts" })}
          />
        )}
        {view.name === "onboarding" && (
          <OnboardingPage
            user={user}
            onOpenDashboard={() => setView({ name: "dashboard" })}
          />
        )}
        {view.name === "settings" && (
          <SettingsPage
            user={user}
            onDeleted={handleDeleted}
            onOpenGuide={() => setView({ name: "onboarding" })}
          />
        )}
      </main>
    </I18nProvider>
  );
}

export default App;
