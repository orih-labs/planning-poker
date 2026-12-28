import { Flex, Spin, Typography } from 'antd';
import React from 'react';

import { useTranslation } from '../../i18n/use-translation';

/**
 * Stand-in for the lobby while a reloaded tab asks the server for its seat back.
 *
 * It replaces the home screen for the length of the restore, so a participant
 * who is still in a room never sees the lobby flash by.
 */
export const SessionRestoring: React.FC = () => {
    const { t } = useTranslation();

    return (
        <Flex align="center" gap={12} justify="center" style={{ paddingBlock: 96 }}>
            <Spin aria-hidden size="small" />
            <Typography.Text role="status">{t('session.restoring')}</Typography.Text>
        </Flex>
    );
};
