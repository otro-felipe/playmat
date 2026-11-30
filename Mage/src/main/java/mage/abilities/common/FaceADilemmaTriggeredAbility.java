package mage.abilities.common;

import mage.abilities.TriggeredAbilityImpl;
import mage.abilities.effects.Effect;
import mage.constants.Zone;
import mage.game.Game;
import mage.game.events.GameEvent;

/**
 * Star Trek: "Whenever you face a dilemma, ..." You face a dilemma as you choose one or more modes for a spell or
 * ability ({@link GameEvent.EventType#FACED_DILEMMA}).
 *
 * @author Thoughtseize
 */
public class FaceADilemmaTriggeredAbility extends TriggeredAbilityImpl {

    public static final String REMINDER = " <i>(You face a dilemma as you choose one or more modes for a spell or ability.)</i>";

    public FaceADilemmaTriggeredAbility(Effect effect) {
        this(effect, false);
    }

    public FaceADilemmaTriggeredAbility(Effect effect, boolean optional) {
        this(Zone.BATTLEFIELD, effect, optional);
    }

    public FaceADilemmaTriggeredAbility(Zone zone, Effect effect, boolean optional) {
        super(zone, effect, optional);
        setTriggerPhrase("Whenever you face a dilemma, ");
    }

    protected FaceADilemmaTriggeredAbility(final FaceADilemmaTriggeredAbility ability) {
        super(ability);
    }

    @Override
    public FaceADilemmaTriggeredAbility copy() {
        return new FaceADilemmaTriggeredAbility(this);
    }

    @Override
    public boolean checkEventType(GameEvent event, Game game) {
        return event.getType() == GameEvent.EventType.FACED_DILEMMA;
    }

    @Override
    public boolean checkTrigger(GameEvent event, Game game) {
        return isControlledBy(event.getPlayerId());
    }

    @Override
    public String getRule() {
        return super.getRule() + REMINDER;
    }
}
