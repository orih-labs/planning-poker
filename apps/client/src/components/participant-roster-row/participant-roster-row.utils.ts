import { Participant } from '@planitpoker/shared';
import { MenuProps } from 'antd';
import React from 'react';

import { Translate } from '../../i18n/i18n-context';

/** Keys of the roster action menu, each pairing with one socket command. */
export const PARTICIPANT_MENU_ACTIONS: readonly string[] = [
    'kick',
    'toggle-co-admin',
    'toggle-role',
    'transfer-host',
];

/** One administrative action that can be taken on a participant. */
export type ParticipantMenuAction = 'kick' | 'toggle-co-admin' | 'toggle-role' | 'transfer-host';

/**
 * Narrows a menu key reported by Ant Design back to a roster action.
 *
 * @param key - The key of the clicked menu item.
 * @returns `true` when the key belongs to the roster action menu.
 */
export const isParticipantMenuAction = (key: React.Key): key is ParticipantMenuAction =>
    typeof key === 'string' && PARTICIPANT_MENU_ACTIONS.includes(key);

/** Arguments of {@link buildParticipantMenuItems}. */
export interface BuildParticipantMenuItemsArgs {
    /** `true` when the current user may hand over the primary host role. */
    canTransferHost: boolean;
    /** Participant the actions are offered for. */
    participant: Participant;
    /** Translator of the active language. */
    t: Translate;
}

/** Actions every administrator may take on a participant. */
const rosterActions = (participant: Participant, t: Translate): NonNullable<MenuProps['items']> => {
    const items: NonNullable<MenuProps['items']> = [
        {
            key: 'toggle-role',
            label: participant.isSpectator
                ? t('participants.menu.makeVoter')
                : t('participants.menu.makeSpectator'),
        },
    ];
    // The primary host is the room owner: the server refuses changing their
    // co-administrator flag, so the row does not offer it.
    if (!participant.isHost) {
        items.push({
            key: 'toggle-co-admin',
            label: participant.isAdmin
                ? t('participants.menu.demote')
                : t('participants.menu.promote'),
        });
    }
    return items;
};

/**
 * Builds the management menu of a single roster row.
 *
 * Toggling a role is always offered; promoting a co-administrator is offered on
 * every row but the primary host's, and handing over the primary host is
 * restricted to the host. The kick is kept visually apart as the destructive
 * option and is not offered on the primary host's row, who cannot be removed.
 *
 * @param args - Whether the host role can be transferred, the target
 *   participant and the active translator.
 * @returns The menu items in display order.
 */
export const buildParticipantMenuItems = ({
    canTransferHost,
    participant,
    t,
}: BuildParticipantMenuItemsArgs): MenuProps['items'] => {
    const items: NonNullable<MenuProps['items']> = [
        ...rosterActions(participant, t),
        ...(canTransferHost
            ? [{ key: 'transfer-host', label: t('participants.menu.transfer') }]
            : ([] as NonNullable<MenuProps['items']>)),
    ];
    if (participant.isHost) {
        return items;
    }
    return [
        ...items,
        { type: 'divider' },
        { danger: true, key: 'kick', label: t('participants.menu.kick') },
    ];
};
