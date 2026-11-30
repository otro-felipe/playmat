package mage.cards.d;

import mage.MageInt;
import mage.MageObjectReference;
import mage.abilities.Ability;
import mage.abilities.DelayedTriggeredAbility;
import mage.abilities.Mode;
import mage.abilities.common.EntersBattlefieldTriggeredAbility;
import mage.abilities.common.delayed.AtTheBeginOfNextEndStepDelayedTriggeredAbility;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.ReturnFromGraveyardToHandTargetEffect;
import mage.abilities.keyword.FlashAbility;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.SubType;
import mage.constants.SuperType;
import mage.constants.Zone;
import mage.counters.CounterType;
import mage.counters.Counters;
import mage.filter.FilterCard;
import mage.filter.StaticFilters;
import mage.filter.common.FilterPermanentCard;
import mage.filter.predicate.Predicates;
import mage.game.Game;
import mage.game.events.GameEvent;
import mage.game.events.ZoneChangeEvent;
import mage.game.permanent.Permanent;
import mage.players.Player;
import mage.target.TargetPermanent;
import mage.target.common.TargetCardInYourGraveyard;
import mage.target.targetpointer.FixedTarget;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class DrLeonardBonesMcCoy extends CardImpl {

    private static final FilterCard filter = new FilterPermanentCard("non-Doctor permanent card from your graveyard");

    static {
        filter.add(Predicates.not(SubType.DOCTOR.getPredicate()));
    }

    public DrLeonardBonesMcCoy(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.CREATURE}, "{1}{G}{G}");

        this.supertype.add(SuperType.LEGENDARY);
        this.subtype.add(SubType.HUMAN);
        this.subtype.add(SubType.DOCTOR);
        this.power = new MageInt(3);
        this.toughness = new MageInt(2);

        // Flash
        this.addAbility(FlashAbility.getInstance());

        // When Dr. McCoy enters, choose one --
        // * Return target non-Doctor permanent card from your graveyard to your hand.
        Ability ability = new EntersBattlefieldTriggeredAbility(new ReturnFromGraveyardToHandTargetEffect());
        ability.addTarget(new TargetCardInYourGraveyard(filter));

        // * Choose up to one other target creature. When it dies this turn, return that card to the battlefield under its owner's control with a +1/+1 counter on it at the beginning of the next end step.
        Mode mode = new Mode(new DrLeonardBonesMcCoyEffect());
        mode.addTarget(new TargetPermanent(0, 1, StaticFilters.FILTER_ANOTHER_TARGET_CREATURE));
        ability.addMode(mode);
        this.addAbility(ability);
    }

    private DrLeonardBonesMcCoy(final DrLeonardBonesMcCoy card) {
        super(card);
    }

    @Override
    public DrLeonardBonesMcCoy copy() {
        return new DrLeonardBonesMcCoy(this);
    }
}

class DrLeonardBonesMcCoyEffect extends OneShotEffect {

    DrLeonardBonesMcCoyEffect() {
        super(Outcome.Benefit);
        staticText = "choose up to one other target creature. When it dies this turn, return that card to the "
                + "battlefield under its owner's control with a +1/+1 counter on it at the beginning of the next end step";
    }

    private DrLeonardBonesMcCoyEffect(final DrLeonardBonesMcCoyEffect effect) {
        super(effect);
    }

    @Override
    public DrLeonardBonesMcCoyEffect copy() {
        return new DrLeonardBonesMcCoyEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Permanent permanent = game.getPermanent(getTargetPointer().getFirst(game, source));
        if (permanent == null) {
            return false;
        }
        game.addDelayedTriggeredAbility(new DrLeonardBonesMcCoyDiesAbility(new MageObjectReference(permanent, game)), source);
        return true;
    }
}

class DrLeonardBonesMcCoyDiesAbility extends DelayedTriggeredAbility {

    private final MageObjectReference mor;

    DrLeonardBonesMcCoyDiesAbility(MageObjectReference mor) {
        super(new DrLeonardBonesMcCoyDelayEffect(), Duration.EndOfTurn, true, false);
        this.mor = mor;
        setTriggerPhrase("When that creature dies this turn, ");
    }

    private DrLeonardBonesMcCoyDiesAbility(final DrLeonardBonesMcCoyDiesAbility ability) {
        super(ability);
        this.mor = ability.mor;
    }

    @Override
    public DrLeonardBonesMcCoyDiesAbility copy() {
        return new DrLeonardBonesMcCoyDiesAbility(this);
    }

    @Override
    public boolean checkEventType(GameEvent event, Game game) {
        return event.getType() == GameEvent.EventType.ZONE_CHANGE;
    }

    @Override
    public boolean checkTrigger(GameEvent event, Game game) {
        ZoneChangeEvent zEvent = (ZoneChangeEvent) event;
        if (!zEvent.isDiesEvent() || !mor.refersTo(zEvent.getTarget(), game)) {
            return false;
        }
        getEffects().setTargetPointer(new FixedTarget(zEvent.getTargetId(), game));
        return true;
    }
}

class DrLeonardBonesMcCoyDelayEffect extends OneShotEffect {

    DrLeonardBonesMcCoyDelayEffect() {
        super(Outcome.PutCreatureInPlay);
        staticText = "return that card to the battlefield under its owner's control with a +1/+1 counter on it "
                + "at the beginning of the next end step";
    }

    private DrLeonardBonesMcCoyDelayEffect(final DrLeonardBonesMcCoyDelayEffect effect) {
        super(effect);
    }

    @Override
    public DrLeonardBonesMcCoyDelayEffect copy() {
        return new DrLeonardBonesMcCoyDelayEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        DelayedTriggeredAbility delayed = new AtTheBeginOfNextEndStepDelayedTriggeredAbility(new DrLeonardBonesMcCoyReturnEffect());
        delayed.getEffects().setTargetPointer(getTargetPointer().copy());
        game.addDelayedTriggeredAbility(delayed, source);
        return true;
    }
}

class DrLeonardBonesMcCoyReturnEffect extends OneShotEffect {

    DrLeonardBonesMcCoyReturnEffect() {
        super(Outcome.PutCreatureInPlay);
        staticText = "return that card to the battlefield under its owner's control with a +1/+1 counter on it";
    }

    private DrLeonardBonesMcCoyReturnEffect(final DrLeonardBonesMcCoyReturnEffect effect) {
        super(effect);
    }

    @Override
    public DrLeonardBonesMcCoyReturnEffect copy() {
        return new DrLeonardBonesMcCoyReturnEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Card card = game.getCard(getTargetPointer().getFirst(game, source));
        if (card == null || game.getState().getZone(card.getId()) != Zone.GRAVEYARD) {
            return false;
        }
        Player owner = game.getPlayer(card.getOwnerId());
        if (owner == null) {
            return false;
        }
        Counters counters = new Counters();
        counters.addCounter(CounterType.P1P1.createInstance());
        game.setEnterWithCounters(card.getId(), counters);
        return owner.moveCards(card, Zone.BATTLEFIELD, source, game);
    }
}
