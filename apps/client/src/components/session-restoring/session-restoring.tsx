import { Flex, Spin, Typography } from 'antd';
import React from 'react';

import { useTranslation } from '../../i18n/use-translation';

/** Vertical padding of the restoring stand-in, in pixels. */
const RESTORING_PADDING_BLOCK = 96;

/**
 * Stand-in for the lobby while a reloaded tab asks the server for its seat back.
 *
 * It replaces the home screen for the length of the restore, so a participant
 * who is still in a room never sees the lobby flash by. The copy is announced
 * by the shell's persistent status region, not by this stand-in.
 */
export const SessionRestoring: React.FC = () => {
    const { t } = useTranslation();

    return (
        <Flex
            align="center"
            gap={12}
            justify="center"
            style={{ paddingBlock: RESTORING_PADDING_BLOCK }}
        >
            <Spin aria-hidden size="small" />
            {/* Duplicate of the shell's polite status region; hidden to avoid a double announcement. */}
            <Typography.Text aria-hidden>{t('session.restoring')}</Typography.Text>
        </Flex>
    );
};
