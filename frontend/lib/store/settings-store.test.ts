import { beforeEach, describe, expect, it } from 'vitest';
import { act } from '@testing-library/react';
import { openerOf, useSettingsStore } from './settings-store';

describe('settings-store', () => {
  beforeEach(() => {
    act(() => {
      useSettingsStore.setState({ open: false, section: 'profile', focus: null, opener: null });
    });
    document.body.replaceChildren();
  });

  it('démarre fermé sur la section profil', () => {
    expect(useSettingsStore.getState().open).toBe(false);
    expect(useSettingsStore.getState().section).toBe('profile');
  });

  it('openSettings sans argument ouvre le modal sans changer de section', () => {
    act(() => {
      useSettingsStore.setState({ section: 'usage' });
      useSettingsStore.getState().openSettings();
    });

    expect(useSettingsStore.getState().open).toBe(true);
    // Réouvrir depuis un CTA générique ne doit pas ramener l'utilisateur sur « profile ».
    expect(useSettingsStore.getState().section).toBe('usage');
  });

  it('openSettings avec une section ouvre directement dessus (deep-link)', () => {
    act(() => {
      useSettingsStore.getState().openSettings('integrations');
    });

    expect(useSettingsStore.getState().open).toBe(true);
    expect(useSettingsStore.getState().section).toBe('integrations');
  });

  it('closeSettings ferme le modal en conservant la section', () => {
    act(() => {
      useSettingsStore.getState().openSettings('security');
      useSettingsStore.getState().closeSettings();
    });

    expect(useSettingsStore.getState().open).toBe(false);
    // La section est gardée pour rouvrir au même endroit.
    expect(useSettingsStore.getState().section).toBe('security');
  });

  it('openSettings peut viser une carte de la section, jusqu’à ce qu’elle soit montrée', () => {
    act(() => {
      useSettingsStore.getState().openSettings('account', 'plan');
    });

    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'account', focus: 'plan' });
    act(() => {
      useSettingsStore.getState().clearFocus();
    });
    expect(useSettingsStore.getState().focus).toBeNull();
  });

  it('ne vise plus la carte une fois fermé, sur une autre section, ou rouvert sans elle', () => {
    for (const leave of [
      () => useSettingsStore.getState().closeSettings(),
      () => useSettingsStore.getState().setSection('profile'),
      () => useSettingsStore.getState().openSettings('account'),
      () => useSettingsStore.getState().openSettings(),
    ]) {
      act(() => {
        useSettingsStore.getState().openSettings('account', 'plan');
        leave();
      });
      expect(useSettingsStore.getState().focus).toBeNull();
    }
  });

  it('retient ce qui a ouvert le modal, et le garde quand un lien du modal change de section', () => {
    const button = document.createElement('button');
    const inside = document.createElement('button');
    document.body.append(button, inside);

    button.focus();
    act(() => useSettingsStore.getState().openSettings('account'));
    expect(useSettingsStore.getState().opener).toBe(button);

    inside.focus();
    act(() => useSettingsStore.getState().openSettings('ai'));
    expect(useSettingsStore.getState().opener).toBe(button);
  });

  it('rend au bouton du menu ce qu’un élément du menu a ouvert, en remontant les sous-menus', () => {
    document.body.innerHTML = `
      <button id="trigger" aria-controls="outer">Menu</button>
      <div role="menu" id="outer">
        <div role="menuitem" id="sub-trigger" aria-controls="inner">Theme</div>
        <div role="menu" id="inner"><div role="menuitem" id="item">Settings</div></div>
      </div>
      <div role="menu" id="loose"><div role="menuitem" id="lost">Alone</div></div>`;
    const trigger = document.getElementById('trigger');

    expect(openerOf(document.getElementById('item'))).toBe(trigger);
    expect(openerOf(document.getElementById('sub-trigger'))).toBe(trigger);
    expect(openerOf(trigger)).toBe(trigger);
    // Un menu sans bouton qui le désigne, ou rien qui ait le focus : rien à qui rendre le focus.
    expect(openerOf(document.getElementById('lost'))).toBeNull();
    expect(openerOf(document.body)).toBeNull();
    expect(openerOf(null)).toBeNull();
  });

  it('setSection change la section sans toucher à l’ouverture', () => {
    act(() => {
      useSettingsStore.getState().setSection('members');
    });

    expect(useSettingsStore.getState().section).toBe('members');
    expect(useSettingsStore.getState().open).toBe(false);
  });
});
