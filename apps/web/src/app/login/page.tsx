import { LoginForm } from './login-form';

export default function LoginPage() {
  return (
    <div className="auth">
      <div className="card">
        <h1>Đăng nhập</h1>
        <LoginForm />
      </div>
    </div>
  );
}
