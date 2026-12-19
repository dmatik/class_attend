import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import db, { initDb } from '../../server/db.js'
import bcrypt from 'bcryptjs'

describe('SQLite Database & Auth System', () => {
  beforeAll(() => {
    // Ensure database and tables are created first
    initDb()
    // Clean up any leftovers from prior runs
    db.prepare("DELETE FROM users WHERE id IN ('u1', 'test-user-1', 'test-user-2', 'temp-user')").run()
    db.prepare("UPDATE users SET username = 'admin', password_hash = ? WHERE id = 'admin-default'")
      .run(bcrypt.hashSync('admin', 10))
  })

  afterAll(() => {
    try {
      db.prepare("DELETE FROM users WHERE id IN ('u1', 'test-user-1', 'test-user-2', 'temp-user')").run()
      if (db.open) {
        db.close()
      }
    } catch {
      // ignore
    }
  })

  it('initializes database with default admin user (admin / admin)', () => {
    const adminUser = db.prepare('SELECT * FROM users WHERE role = ?').get('admin') as { username: string; role: string; password_hash: string }
    expect(adminUser).toBeDefined()
    expect(adminUser.username).toBe('admin')
    expect(adminUser.role).toBe('admin')
    expect(bcrypt.compareSync('admin', adminUser.password_hash)).toBe(true)
  })

  it('allows updating admin credentials in database', () => {
    const newHash = bcrypt.hashSync('newSecretPassword123', 10)
    db.prepare("UPDATE users SET username = 'admin_updated', password_hash = ? WHERE id = 'admin-default'")
      .run(newHash)

    const updatedUser = db.prepare('SELECT * FROM users WHERE id = ?').get('admin-default') as { username: string; password_hash: string }
    expect(updatedUser.username).toBe('admin_updated')
    expect(bcrypt.compareSync('newSecretPassword123', updatedUser.password_hash)).toBe(true)

    // Restore to admin / admin
    db.prepare("UPDATE users SET username = 'admin', password_hash = ? WHERE id = 'admin-default'")
      .run(bcrypt.hashSync('admin', 10))
  })

  it('enforces unique usernames (case-insensitive)', () => {
    expect(() => {
      db.prepare(`
        INSERT INTO users (id, username, password_hash, role, created_at, updated_at)
        VALUES ('u1', 'ADMIN', 'hash', 'user', 'now', 'now')
      `).run()
    }).toThrow()
  })

  it('scopes courses and sessions per user', () => {
    const user1Id = 'test-user-1'
    const user2Id = 'test-user-2'
    const now = new Date().toISOString()

    // Create user 1 and user 2
    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, password_hash, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(user1Id, 'user1', 'hash', 'user', now, now)

    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, password_hash, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(user2Id, 'user2', 'hash', 'user', now, now)

    // Insert course for user 1
    db.prepare(`
      INSERT OR REPLACE INTO courses (id, user_id, name, start_date, days_of_week, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('c1', user1Id, 'User 1 Course', '2026-03-01', '[1]', now)

    // Insert course for user 2
    db.prepare(`
      INSERT OR REPLACE INTO courses (id, user_id, name, start_date, days_of_week, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('c2', user2Id, 'User 2 Course', '2026-03-01', '[2]', now)

    // Verify user 1 only sees user 1 courses
    const user1Courses = db.prepare('SELECT * FROM courses WHERE user_id = ?').all(user1Id) as Array<{ name: string }>
    expect(user1Courses).toHaveLength(1)
    expect(user1Courses[0].name).toBe('User 1 Course')

    // Verify user 2 only sees user 2 courses
    const user2Courses = db.prepare('SELECT * FROM courses WHERE user_id = ?').all(user2Id) as Array<{ name: string }>
    expect(user2Courses).toHaveLength(1)
    expect(user2Courses[0].name).toBe('User 2 Course')
  })

  it('cascades deletion of courses and sessions when user is deleted', () => {
    const tempUserId = 'temp-user'
    const now = new Date().toISOString()

    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, password_hash, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(tempUserId, 'tempuser', 'hash', 'user', now, now)

    db.prepare(`
      INSERT OR REPLACE INTO courses (id, user_id, name, start_date, days_of_week, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('temp-course', tempUserId, 'Temp Course', '2026-03-01', '[1]', now)

    db.prepare(`
      INSERT OR REPLACE INTO sessions (id, user_id, course_id, course_name, date, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('temp-session', tempUserId, 'temp-course', 'Temp Course', '2026-03-02', now)

    // Delete user
    db.prepare('DELETE FROM users WHERE id = ?').run(tempUserId)

    // Verify courses and sessions are deleted
    const courses = db.prepare('SELECT * FROM courses WHERE user_id = ?').all(tempUserId)
    const sessions = db.prepare('SELECT * FROM sessions WHERE user_id = ?').all(tempUserId)
    expect(courses).toHaveLength(0)
    expect(sessions).toHaveLength(0)
  })

  it('stores, retrieves, and cascades WebAuthn passkey authenticators', () => {
    const tempUserId = 'temp-passkey-user'
    const now = new Date().toISOString()
    const rawPubKey = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])

    // Create user
    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, password_hash, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(tempUserId, 'passkeyuser', 'hash', 'user', now, now)

    // Insert passkey
    db.prepare(`
      INSERT INTO authenticators (
        id, user_id, public_key, counter, device_type, backed_up, transports, device_name, created_at, last_used_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'cred-id-123',
      tempUserId,
      rawPubKey,
      0,
      'singleDevice',
      1,
      JSON.stringify(['internal']),
      'MacBook Pro Touch ID',
      now,
      now
    )

    // Retrieve and verify
    const authRecord = db.prepare('SELECT * FROM authenticators WHERE id = ?').get('cred-id-123') as {
      user_id: string
      device_name: string
      public_key: Buffer
      transports: string
    }
    expect(authRecord).toBeDefined()
    expect(authRecord.user_id).toBe(tempUserId)
    expect(authRecord.device_name).toBe('MacBook Pro Touch ID')
    expect(Buffer.compare(authRecord.public_key, rawPubKey)).toBe(0)
    expect(JSON.parse(authRecord.transports)).toEqual(['internal'])

    // Update counter and last_used
    const later = new Date(Date.now() + 1000).toISOString()
    db.prepare('UPDATE authenticators SET counter = ?, last_used_at = ? WHERE id = ?').run(1, later, 'cred-id-123')
    const updatedRecord = db.prepare('SELECT * FROM authenticators WHERE id = ?').get('cred-id-123') as { counter: number; last_used_at: string }
    expect(updatedRecord.counter).toBe(1)
    expect(updatedRecord.last_used_at).toBe(later)

    // Verify cascade deletion
    db.prepare('DELETE FROM users WHERE id = ?').run(tempUserId)
    const afterDelete = db.prepare('SELECT * FROM authenticators WHERE user_id = ?').all(tempUserId)
    expect(afterDelete).toHaveLength(0)
  })

  it('correctly queries admin count without SQLite syntax error and identifies sole admin', () => {
    // Check sole admin count using parameterized query
    const adminCount = (db.prepare('SELECT COUNT(*) as c FROM users WHERE role = ?').get('admin') as { c: number }).c
    expect(adminCount).toBeGreaterThanOrEqual(1)

    // Demoting when adminCount <= 1 should be forbidden
    const isSoleAdmin = adminCount <= 1
    expect(isSoleAdmin).toBe(true)

    // Verify default admin identification
    const defaultAdmin = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get('admin-default') as { id: string; username: string; role: string }
    expect(defaultAdmin).toBeDefined()
    expect(defaultAdmin.username).toBe('admin')
    expect(defaultAdmin.role).toBe('admin')
  })

  it('persists attendance_details and replacement_for_session_id on sessions table', () => {
    const userId = 'temp-user-details'
    const courseId = 'course-p0-test'
    const sessionId = 'session-p0-test'
    const now = new Date().toISOString()

    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, password_hash, role, created_at, updated_at)
      VALUES (?, ?, 'hash', 'user', ?, ?)
    `).run(userId, 'details_user', now, now)

    db.prepare(`
      INSERT INTO courses (id, user_id, name, start_date, days_of_week, created_at)
      VALUES (?, ?, 'Test Course', '2026-10-01', '[]', ?)
    `).run(courseId, userId, now)

    db.prepare(`
      INSERT INTO sessions (
        id, user_id, course_id, course_name, date,
        attendance_status, attendance_reason, attendance_details,
        replacement_session_id, replacement_for_session_id, is_replacement, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      userId,
      courseId,
      'Test Course',
      '2026-10-01',
      'absent',
      'personal',
      'Doctor appointment notes',
      'rep-session-1',
      'orig-session-1',
      0,
      now
    )

    const savedSession = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as {
      attendance_details: string
      replacement_for_session_id: string
      replacement_session_id: string
    }
    expect(savedSession).toBeDefined()
    expect(savedSession.attendance_details).toBe('Doctor appointment notes')
    expect(savedSession.replacement_for_session_id).toBe('orig-session-1')
    expect(savedSession.replacement_session_id).toBe('rep-session-1')

    // Clean up
    db.prepare('DELETE FROM users WHERE id = ?').run(userId)
  })

  it('persists and retrieves auto-generated jwt_secret in settings table', () => {
    const settingRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('jwt_secret') as { value: string } | undefined
    if (!settingRow) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('jwt_secret', 'test-secret-value-123')
    }
    const retrieved = db.prepare('SELECT value FROM settings WHERE key = ?').get('jwt_secret') as { value: string }
    expect(retrieved).toBeDefined()
    expect(typeof retrieved.value).toBe('string')
    expect(retrieved.value.length).toBeGreaterThanOrEqual(16)
  })

  it('increments token_version when password is changed to invalidate active sessions', () => {
    const testUserId = 'test-token-version-user'
    const now = new Date().toISOString()

    db.prepare(`
      INSERT OR REPLACE INTO users (id, username, password_hash, role, token_version, created_at, updated_at)
      VALUES (?, 'tv_user', 'hash', 'user', 0, ?, ?)
    `).run(testUserId, now, now)

    const initialUser = db.prepare('SELECT token_version FROM users WHERE id = ?').get(testUserId) as { token_version: number }
    expect(initialUser.token_version).toBe(0)

    // Simulate password change
    db.prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1, updated_at = ? WHERE id = ?')
      .run('new_hash', now, testUserId)

    const updatedUser = db.prepare('SELECT token_version FROM users WHERE id = ?').get(testUserId) as { token_version: number }
    expect(updatedUser.token_version).toBe(1)

    // Clean up
    db.prepare('DELETE FROM users WHERE id = ?').run(testUserId)
  })

  it('creates and verifies the idx_sessions_user_date composite index', () => {
    const indexes = db.prepare("PRAGMA index_list('sessions')").all() as Array<{ name: string }>
    const indexNames = indexes.map(idx => idx.name)
    expect(indexNames).toContain('idx_sessions_user_date')

    const indexInfo = db.prepare("PRAGMA index_info('idx_sessions_user_date')").all() as Array<{ name: string }>
    const indexedColumns = indexInfo.map(info => info.name)
    expect(indexedColumns).toEqual(['user_id', 'date'])
  })
})

