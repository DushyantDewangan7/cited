// Connection strings for the test database. The owner runs migrations and
// resets data; the app connects as app_user, exactly as in production, so
// row-level security applies to every query the tests make through the app.
const admin = new URL(
  process.env.TEST_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5433/postgres',
);

export const TEST_DB = 'cited_test';
export const ADMIN_URL = admin.toString();

function urlFor(user: string, password: string): string {
  const u = new URL(admin.toString());
  u.username = user;
  u.password = password;
  u.pathname = `/${TEST_DB}`;
  return u.toString();
}

export const OWNER_URL = urlFor(
  decodeURIComponent(admin.username),
  decodeURIComponent(admin.password),
);
// Same password as .env.example: the role is cluster-wide, shared with the dev database.
export const APP_URL = urlFor('app_user', 'app_user_dev_password');
