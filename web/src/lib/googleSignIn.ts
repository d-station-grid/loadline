/**
 * Google でのログインを受け付けるか。ビルド時の環境変数で決め、"true" のときだけ受け付ける。
 * 受け付けないときも、ログイン済みの人はそのまま使える（ログイン状態の復元は止めない）
 */
export function googleSignInEnabled(): boolean {
  return import.meta.env.VITE_GOOGLE_SIGN_IN_ENABLED === "true";
}
