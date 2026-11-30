package mage.server.record;

import mage.game.Table;
import mage.game.Table.TableRecorder;
import mage.game.result.ResultProtos.TableProto;
import mage.server.managers.UserManager;

public class TableRecorderImpl implements TableRecorder {

    private final UserManager userManager;

    public TableRecorderImpl(UserManager userManager) {
        this.userManager = userManager;
    }

    @Override
    public void record(Table table) {
        if (mage.server.analysis.AnalysisForks.get().isForkTable(table.getId())) {
            return; // admin analysis forks never reach match history or user stats
        }
        TableProto proto = table.toProto();
        TableRecordRepository.instance.add(new TableRecord(proto, proto.getEndTimeMs()));
        userManager.updateUserHistory();
    }
}
