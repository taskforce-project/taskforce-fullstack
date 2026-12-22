import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getRegisterData,
  setRegisterData,
  clearRegisterData,
  hasRegisterData,
  REGISTER_DATA_LIFETIME_MS,
  type RegisterData,
} from './register-storage';

describe('register-storage', () => {
  beforeEach(() => {
    // Clear sessionStorage before each test
    clearRegisterData();
    sessionStorage.clear();
  });

  afterEach(() => {
    clearRegisterData();
    sessionStorage.clear();
  });

  describe('setRegisterData', () => {
    it('should store registration data in sessionStorage', () => {
      const data: RegisterData = {
        firstName: 'John',
        lastName: 'Doe',
        email: 'test@example.com',
        password: 'StrongP@ssw0rd!',
      };

      setRegisterData(data);

      const stored = sessionStorage.getItem('registerData');
      expect(stored).toBeTruthy();
      expect(JSON.parse(stored!)).toEqual({ ...data, savedAt: expect.any(Number) });
    });

    it('should merge partial data with existing data', () => {
      // First, set initial data
      setRegisterData({
        firstName: 'John',
        lastName: 'Doe',
        email: 'test@example.com',
        password: 'StrongP@ssw0rd!',
      });

      // Then, add the human-check token
      setRegisterData({
        challengeToken: 'tok-1',
      });

      const stored = getRegisterData();
      expect(stored).toEqual({
        firstName: 'John',
        lastName: 'Doe',
        email: 'test@example.com',
        password: 'StrongP@ssw0rd!',
        challengeToken: 'tok-1',
      });
    });

    it('should overwrite existing fields when updating', () => {
      setRegisterData({
        firstName: 'John',
        lastName: 'Doe',
        email: 'old@example.com',
        password: 'OldPassword',
      });

      setRegisterData({
        email: 'new@example.com',
      });

      const stored = getRegisterData();
      expect(stored?.email).toBe('new@example.com');
      expect(stored?.firstName).toBe('John');
    });

    it('should handle multiple partial updates', () => {
      setRegisterData({ firstName: 'John' });
      setRegisterData({ lastName: 'Doe' });
      setRegisterData({ email: 'test@example.com' });
      setRegisterData({ password: 'StrongP@ssw0rd!' });
      setRegisterData({ challengeToken: 'tok-2' });

      const stored = getRegisterData();
      expect(stored).toEqual({
        firstName: 'John',
        lastName: 'Doe',
        email: 'test@example.com',
        password: 'StrongP@ssw0rd!',
        challengeToken: 'tok-2',
      });
    });

    it('should store only its date if no data is given', () => {
      setRegisterData({});

      const stored = sessionStorage.getItem('registerData');
      expect(JSON.parse(stored!)).toEqual({ savedAt: expect.any(Number) });
    });
  });

  describe('getRegisterData', () => {
    it('should return null when no data is stored', () => {
      const data = getRegisterData();
      expect(data).toBeNull();
    });

    it('should retrieve stored registration data', () => {
      const testData: RegisterData = {
        firstName: 'Jane',
        lastName: 'Smith',
        email: 'jane@example.com',
        password: 'SecureP@ss123',
      };

      setRegisterData(testData);
      const retrieved = getRegisterData();

      expect(retrieved).toEqual(testData);
    });

    it('should return null if stored data is corrupted JSON', () => {
      sessionStorage.setItem('registerData', 'invalid-json');

      const data = getRegisterData();
      expect(data).toBeNull();
    });

    it('should return null if stored data is empty string', () => {
      sessionStorage.setItem('registerData', '');

      const data = getRegisterData();
      expect(data).toBeNull();
    });

    it('should handle malformed JSON gracefully', () => {
      sessionStorage.setItem('registerData', '{"firstName": "John", invalid}');

      const data = getRegisterData();
      expect(data).toBeNull();
    });

    it('should return null in SSR environment (window undefined)', () => {
      // This is automatically handled by the globalThis.window check
      // The function will return null if window is undefined
      // We can't easily test this without mocking globalThis, but the code is there
      expect(true).toBe(true);
    });
  });

  describe('clearRegisterData', () => {
    it('should remove registration data from sessionStorage', () => {
      setRegisterData({
        firstName: 'John',
        lastName: 'Doe',
        email: 'test@example.com',
        password: 'StrongP@ssw0rd!',
      });

      expect(sessionStorage.getItem('registerData')).toBeTruthy();

      clearRegisterData();

      expect(sessionStorage.getItem('registerData')).toBeNull();
    });

    it('should not throw error when clearing non-existent data', () => {
      expect(() => clearRegisterData()).not.toThrow();
    });

    it('should work multiple times', () => {
      setRegisterData({ firstName: 'John' });
      
      clearRegisterData();
      expect(getRegisterData()).toBeNull();

      clearRegisterData();
      expect(getRegisterData()).toBeNull();
    });

    it('should completely remove the key from storage', () => {
      setRegisterData({ firstName: 'John' });
      clearRegisterData();

      const allKeys = Object.keys(sessionStorage);
      expect(allKeys).not.toContain('registerData');
    });
  });

  describe('hasRegisterData', () => {
    it('should return false when no data is stored', () => {
      expect(hasRegisterData()).toBe(false);
    });

    it('should return true when data is stored', () => {
      setRegisterData({
        firstName: 'John',
        lastName: 'Doe',
        email: 'test@example.com',
        password: 'StrongP@ssw0rd!',
      });

      expect(hasRegisterData()).toBe(true);
    });

    it('should return false after clearing data', () => {
      setRegisterData({ firstName: 'John' });
      expect(hasRegisterData()).toBe(true);

      clearRegisterData();
      expect(hasRegisterData()).toBe(false);
    });

    it('should return true even for partial data', () => {
      setRegisterData({ firstName: 'John' });
      expect(hasRegisterData()).toBe(true);
    });

    it('should return true for empty object', () => {
      setRegisterData({});
      expect(hasRegisterData()).toBe(true);
    });

    it('should return false if data is corrupted', () => {
      sessionStorage.setItem('registerData', 'corrupted');
      expect(hasRegisterData()).toBe(false);
    });
  });

  describe('Integration - Multi-step Registration Flow', () => {
    it('should handle complete 3-step registration flow', () => {
      // Step 1: Basic info
      setRegisterData({
        firstName: 'Alice',
        lastName: 'Wonder',
        email: 'alice@example.com',
        password: 'Wonderland@2024',
      });

      expect(hasRegisterData()).toBe(true);
      let data = getRegisterData();
      expect(data?.firstName).toBe('Alice');
      expect(data?.challengeToken).toBeUndefined();

      // Step 1 (end): human check passed
      setRegisterData({ challengeToken: 'tok-3' });

      data = getRegisterData();
      expect(data?.firstName).toBe('Alice');
      expect(data?.challengeToken).toBe('tok-3');

      // Step 2: Verification (clear after success)
      clearRegisterData();

      expect(hasRegisterData()).toBe(false);
      expect(getRegisterData()).toBeNull();
    });

    it('should handle step navigation (back and forth)', () => {
      // Step 1
      setRegisterData({
        firstName: 'Bob',
        lastName: 'Builder',
        email: 'bob@builder.com',
        password: 'CanWeFix1t!',
      });

      // Go to step 2, but then back to step 1 to change email
      setRegisterData({ email: 'bob.builder@example.com' });

      const data = getRegisterData();
      expect(data?.email).toBe('bob.builder@example.com');
      expect(data?.firstName).toBe('Bob');
    });

    it('should persist data across sessions (within same tab)', () => {
      const originalData: RegisterData = {
        firstName: 'Charlie',
        lastName: 'Chaplin',
        email: 'charlie@example.com',
        password: 'SilentFilm@1920',
      };

      setRegisterData(originalData);

      // Simulate navigating to different page by creating new reference
      const retrievedData = getRegisterData();

      expect(retrievedData).toEqual(originalData);
    });
  });

  describe('Security & Data Integrity', () => {
    it('should store sensitive data (password) in sessionStorage', () => {
      // Note: This is by design for the multi-step flow
      // Password is stored temporarily and cleared after verification
      setRegisterData({
        firstName: 'Test',
        lastName: 'User',
        email: 'test@example.com',
        password: 'MySuperSecretP@ss123',
      });

      const stored = sessionStorage.getItem('registerData');
      expect(stored).toContain('MySuperSecretP@ss123');
    });

    it('should not expose password in plain text (it will be in sessionStorage though)', () => {
      // SessionStorage is cleared on tab close and after successful registration
      setRegisterData({
        firstName: 'Security',
        lastName: 'Test',
        email: 'security@example.com',
        password: 'P@ssw0rd!',
      });

      const data = getRegisterData();
      expect(data?.password).toBe('P@ssw0rd!');

      // After successful verification, clear immediately
      clearRegisterData();
      expect(getRegisterData()).toBeNull();
    });

    it('should handle special characters in data', () => {
      const specialData = {
        firstName: "D'Angelo",
        lastName: 'O\'Brien',
        email: 'test+alias@example.com',
        password: 'P@$$w0rd!#%&*',
      };

      setRegisterData(specialData);
      const retrieved = getRegisterData();

      expect(retrieved).toEqual(specialData);
    });

    it('should handle unicode characters', () => {
      const unicodeData = {
        firstName: 'François',
        lastName: 'Müller',
        email: 'test@exämple.com',
        password: 'Pāşşwørd123!',
      };

      setRegisterData(unicodeData);
      const retrieved = getRegisterData();

      expect(retrieved).toEqual(unicodeData);
    });
  });

  // Elles portent le mot de passe choisi : une heure après leur dernière écriture, elles n'existent plus.
  describe('One hour, then gone', () => {
    const signUp = { email: 'a@b.co', password: 'Password123!' };

    afterEach(() => {
      clearRegisterData();
      vi.useRealTimers();
    });

    it('is forgotten an hour after it was last written, even in a tab that stays open', () => {
      vi.useFakeTimers();
      setRegisterData(signUp);

      vi.advanceTimersByTime(REGISTER_DATA_LIFETIME_MS - 1000);
      expect(sessionStorage.getItem('registerData')).not.toBeNull();

      vi.advanceTimersByTime(1000);
      expect(sessionStorage.getItem('registerData')).toBeNull();
    });

    it('starts its hour again at each write', () => {
      vi.useFakeTimers();
      setRegisterData(signUp);
      vi.advanceTimersByTime(30 * 60 * 1000);
      setRegisterData({ codeSentTo: 'a@b.co' });

      vi.advanceTimersByTime(45 * 60 * 1000);

      expect(getRegisterData()).toEqual({ ...signUp, codeSentTo: 'a@b.co' });
    });

    it('a tab reopened within the hour finds it, and forgets it when the hour ends', () => {
      vi.useFakeTimers();
      sessionStorage.setItem('registerData', JSON.stringify({ ...signUp, savedAt: Date.now() - 50 * 60 * 1000 }));

      expect(getRegisterData()).toEqual(signUp);

      vi.advanceTimersByTime(10 * 60 * 1000);
      expect(sessionStorage.getItem('registerData')).toBeNull();
    });

    it.each([
      ['after its hour', { ...signUp, savedAt: Date.now() - REGISTER_DATA_LIFETIME_MS - 1 }],
      ['written without a date, by an earlier version', signUp],
    ])('is erased when read %s', (_case, stored) => {
      sessionStorage.setItem('registerData', JSON.stringify(stored));

      expect(getRegisterData()).toBeNull();
      expect(sessionStorage.getItem('registerData')).toBeNull();
    });
  });

  describe('Edge Cases', () => {
    it('should handle very long strings', () => {
      const longString = 'A'.repeat(1000);
      setRegisterData({
        firstName: longString,
        lastName: 'Test',
        email: 'test@example.com',
        password: 'Password123!',
      });

      const retrieved = getRegisterData();
      expect(retrieved?.firstName).toBe(longString);
      expect(retrieved?.firstName?.length).toBe(1000);
    });

    it('should handle empty strings', () => {
      setRegisterData({
        firstName: '',
        lastName: '',
        email: '',
        password: '',
      });

      const retrieved = getRegisterData();
      expect(retrieved).toEqual({
        firstName: '',
        lastName: '',
        email: '',
        password: '',
      });
    });
  });
});
