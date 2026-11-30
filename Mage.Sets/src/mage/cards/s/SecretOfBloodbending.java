package mage.cards.s;

import mage.abilities.Ability;
import mage.abilities.DelayedTriggeredAbility;
import mage.abilities.condition.common.WaterbendedCondition;
import mage.abilities.decorator.ConditionalOneShotEffect;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.ExileSpellEffect;
import mage.abilities.effects.common.turn.ControlTargetPlayerNextTurnEffect;
import mage.abilities.keyword.WaterbendAbility;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.SubType;
import mage.game.Game;
import mage.game.events.GameEvent;
import mage.players.Player;
import mage.target.common.TargetOpponent;
import mage.util.CardUtil;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class SecretOfBloodbending extends CardImpl {

    public SecretOfBloodbending(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.SORCERY}, "{U}{U}{U}{U}");

        this.subtype.add(SubType.LESSON);

        // As an additional cost to cast this spell, you may waterbend {10}.
        this.addAbility(new WaterbendAbility(10));

        // You control target opponent during their next combat phase. If this spell's additional cost was paid, you control that player during their next turn instead.
        this.getSpellAbility().addEffect(new ConditionalOneShotEffect(
                new ControlTargetPlayerNextTurnEffect(), new SecretOfBloodbendingCombatEffect(), WaterbendedCondition.instance,
                "you control target opponent during their next combat phase. If this spell's additional cost was paid, "
                        + "you control that player during their next turn instead. <i>(You see all cards that player "
                        + "could see and make all decisions for them.)</i>"
        ));
        this.getSpellAbility().addTarget(new TargetOpponent());

        // Exile Secret of Bloodbending.
        this.getSpellAbility().addEffect(new ExileSpellEffect().concatBy("<br>"));
    }

    private SecretOfBloodbending(final SecretOfBloodbending card) {
        super(card);
    }

    @Override
    public SecretOfBloodbending copy() {
        return new SecretOfBloodbending(this);
    }
}

class SecretOfBloodbendingCombatEffect extends OneShotEffect {

    SecretOfBloodbendingCombatEffect() {
        super(Outcome.GainControl);
        staticText = "you control target opponent during their next combat phase";
    }

    private SecretOfBloodbendingCombatEffect(final SecretOfBloodbendingCombatEffect effect) {
        super(effect);
    }

    @Override
    public SecretOfBloodbendingCombatEffect copy() {
        return new SecretOfBloodbendingCombatEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player opponent = game.getPlayer(source.getFirstTarget());
        if (opponent == null || opponent.getId().equals(source.getControllerId())) {
            return false;
        }
        game.addDelayedTriggeredAbility(new SecretOfBloodbendingCombatAbility(opponent.getId(), true), source);
        return true;
    }
}

/**
 * Starts (at the beginning of that player's next combat phase) or ends (at the end of that combat phase) the control.
 */
class SecretOfBloodbendingCombatAbility extends DelayedTriggeredAbility {

    private final UUID opponentId;
    private final boolean start;

    SecretOfBloodbendingCombatAbility(UUID opponentId, boolean start) {
        super(new SecretOfBloodbendingControlEffect(opponentId, start), Duration.EndOfGame, true, false);
        this.opponentId = opponentId;
        this.start = start;
        this.setRuleVisible(false);
    }

    private SecretOfBloodbendingCombatAbility(final SecretOfBloodbendingCombatAbility ability) {
        super(ability);
        this.opponentId = ability.opponentId;
        this.start = ability.start;
    }

    @Override
    public SecretOfBloodbendingCombatAbility copy() {
        return new SecretOfBloodbendingCombatAbility(this);
    }

    @Override
    public boolean checkEventType(GameEvent event, Game game) {
        return event.getType() == (start ? GameEvent.EventType.COMBAT_PHASE_PRE : GameEvent.EventType.COMBAT_PHASE_POST);
    }

    @Override
    public boolean checkTrigger(GameEvent event, Game game) {
        return game.isActivePlayer(opponentId);
    }

    @Override
    public boolean isInactive(Game game) {
        Player opponent = game.getPlayer(opponentId);
        return opponent == null || !opponent.isInGame();
    }
}

class SecretOfBloodbendingControlEffect extends OneShotEffect {

    private final UUID opponentId;
    private final boolean start;

    SecretOfBloodbendingControlEffect(UUID opponentId, boolean start) {
        super(Outcome.GainControl);
        this.opponentId = opponentId;
        this.start = start;
    }

    private SecretOfBloodbendingControlEffect(final SecretOfBloodbendingControlEffect effect) {
        super(effect);
        this.opponentId = effect.opponentId;
        this.start = effect.start;
    }

    @Override
    public SecretOfBloodbendingControlEffect copy() {
        return new SecretOfBloodbendingControlEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        Player opponent = game.getPlayer(opponentId);
        if (controller == null || opponent == null) {
            return false;
        }
        if (start) {
            controller.controlPlayersTurn(game, opponentId, CardUtil.getSourceLogName(game, source));
            game.addDelayedTriggeredAbility(new SecretOfBloodbendingCombatAbility(opponentId, false), source);
        } else if (!opponent.isGameUnderControl()) {
            opponent.setGameUnderYourControl(game, true);
            game.informPlayers(controller.getLogName() + " lost control over " + opponent.getLogName());
        }
        return true;
    }
}
