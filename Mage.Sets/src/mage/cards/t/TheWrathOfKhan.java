package mage.cards.t;

import mage.abilities.Ability;
import mage.abilities.DelayedTriggeredAbility;
import mage.abilities.common.SagaAbility;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.DamageTargetEffect;
import mage.abilities.effects.common.SacrificeOpponentsEffect;
import mage.abilities.effects.common.UntapTargetEffect;
import mage.abilities.effects.common.continuous.GainAbilityTargetEffect;
import mage.abilities.effects.common.continuous.GainControlTargetEffect;
import mage.abilities.keyword.HasteAbility;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.SagaChapter;
import mage.constants.SubType;
import mage.filter.FilterPermanent;
import mage.filter.StaticFilters;
import mage.filter.predicate.permanent.TokenPredicate;
import mage.game.Game;
import mage.game.events.GameEvent;
import mage.game.permanent.Permanent;
import mage.players.Player;
import mage.target.TargetPermanent;
import mage.target.common.TargetCardInHand;
import mage.target.targetpointer.FixedTarget;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class TheWrathOfKhan extends CardImpl {

    private static final FilterPermanent filter = new FilterPermanent("nontoken permanent");

    static {
        filter.add(TokenPredicate.FALSE);
    }

    public TheWrathOfKhan(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.ENCHANTMENT}, "{2}{R}");

        this.subtype.add(SubType.SAGA);

        // (As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)
        SagaAbility sagaAbility = new SagaAbility(this);

        // I -- This Saga deals 4 damage to target creature an opponent controls. At the beginning of the next combat this turn, gain control of that creature until end of turn. Untap it. It gains haste until end of turn.
        sagaAbility.addChapterEffect(this, SagaChapter.CHAPTER_I, SagaChapter.CHAPTER_I,
                new TheWrathOfKhanEffect(), new TargetPermanent(StaticFilters.FILTER_OPPONENTS_PERMANENT_CREATURE));

        // II -- You may exile a card from your hand. If you do, draw a card.
        sagaAbility.addChapterEffect(this, SagaChapter.CHAPTER_II, new TheWrathOfKhanRummageEffect());

        // III -- Each opponent sacrifices a nontoken permanent of their choice.
        sagaAbility.addChapterEffect(this, SagaChapter.CHAPTER_III, new SacrificeOpponentsEffect(filter));

        this.addAbility(sagaAbility);
    }

    private TheWrathOfKhan(final TheWrathOfKhan card) {
        super(card);
    }

    @Override
    public TheWrathOfKhan copy() {
        return new TheWrathOfKhan(this);
    }
}

class TheWrathOfKhanEffect extends OneShotEffect {

    TheWrathOfKhanEffect() {
        super(Outcome.Damage);
        staticText = "this Saga deals 4 damage to target creature an opponent controls. At the beginning of the next "
                + "combat this turn, gain control of that creature until end of turn. Untap it. It gains haste until end of turn";
    }

    private TheWrathOfKhanEffect(final TheWrathOfKhanEffect effect) {
        super(effect);
    }

    @Override
    public TheWrathOfKhanEffect copy() {
        return new TheWrathOfKhanEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Permanent permanent = game.getPermanent(getTargetPointer().getFirst(game, source));
        if (permanent == null) {
            return false;
        }
        FixedTarget fixedTarget = new FixedTarget(permanent, game);
        new DamageTargetEffect(4).setTargetPointer(fixedTarget.copy()).apply(game, source);
        game.addDelayedTriggeredAbility(new TheWrathOfKhanDelayedTriggeredAbility(fixedTarget), source);
        return true;
    }
}

class TheWrathOfKhanDelayedTriggeredAbility extends DelayedTriggeredAbility {

    TheWrathOfKhanDelayedTriggeredAbility(FixedTarget target) {
        super(new GainControlTargetEffect(Duration.EndOfTurn).setTargetPointer(target.copy()), Duration.EndOfTurn, true, false);
        this.addEffect(new UntapTargetEffect().setTargetPointer(target.copy()));
        this.addEffect(new GainAbilityTargetEffect(HasteAbility.getInstance(), Duration.EndOfTurn).setTargetPointer(target.copy()));
        setTriggerPhrase("At the beginning of the next combat this turn, ");
    }

    private TheWrathOfKhanDelayedTriggeredAbility(final TheWrathOfKhanDelayedTriggeredAbility ability) {
        super(ability);
    }

    @Override
    public TheWrathOfKhanDelayedTriggeredAbility copy() {
        return new TheWrathOfKhanDelayedTriggeredAbility(this);
    }

    @Override
    public boolean checkEventType(GameEvent event, Game game) {
        return event.getType() == GameEvent.EventType.COMBAT_PHASE_PRE;
    }

    @Override
    public boolean checkTrigger(GameEvent event, Game game) {
        return true;
    }
}

class TheWrathOfKhanRummageEffect extends OneShotEffect {

    TheWrathOfKhanRummageEffect() {
        super(Outcome.DrawCard);
        staticText = "you may exile a card from your hand. If you do, draw a card";
    }

    private TheWrathOfKhanRummageEffect(final TheWrathOfKhanRummageEffect effect) {
        super(effect);
    }

    @Override
    public TheWrathOfKhanRummageEffect copy() {
        return new TheWrathOfKhanRummageEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        if (controller == null || controller.getHand().isEmpty()) {
            return false;
        }
        TargetCardInHand target = new TargetCardInHand(0, 1, StaticFilters.FILTER_CARD_A);
        controller.choose(Outcome.Exile, controller.getHand(), target, source, game);
        Card card = game.getCard(target.getFirstTarget());
        if (card == null || !controller.moveCards(card, mage.constants.Zone.EXILED, source, game)) {
            return false;
        }
        controller.drawCards(1, source, game);
        return true;
    }
}
