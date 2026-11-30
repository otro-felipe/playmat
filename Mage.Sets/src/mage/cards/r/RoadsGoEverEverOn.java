package mage.cards.r;

import mage.abilities.Ability;
import mage.abilities.DelayedTriggeredAbility;
import mage.abilities.common.SagaAbility;
import mage.abilities.dynamicvalue.common.PermanentsOnBattlefieldCount;
import mage.abilities.effects.OneShotEffect;
import mage.abilities.effects.common.CreateDelayedTriggeredAbilityEffect;
import mage.abilities.effects.common.GainLifeEffect;
import mage.abilities.effects.common.continuous.BoostTargetEffect;
import mage.cards.Card;
import mage.cards.CardImpl;
import mage.cards.CardSetInfo;
import mage.cards.Cards;
import mage.cards.CardsImpl;
import mage.constants.CardType;
import mage.constants.Duration;
import mage.constants.Outcome;
import mage.constants.SagaChapter;
import mage.constants.SubType;
import mage.constants.SuperType;
import mage.constants.Zone;
import mage.filter.FilterCard;
import mage.filter.common.FilterControlledPermanent;
import mage.game.ExileZone;
import mage.game.Game;
import mage.game.events.GameEvent;
import mage.players.Player;
import mage.target.TargetCard;
import mage.target.common.TargetCardInLibrary;
import mage.target.common.TargetControlledCreaturePermanent;
import mage.util.CardUtil;

import java.util.UUID;

/**
 * @author Thoughtseize
 */
public final class RoadsGoEverEverOn extends CardImpl {

    public RoadsGoEverEverOn(UUID ownerId, CardSetInfo setInfo) {
        super(ownerId, setInfo, new CardType[]{CardType.ENCHANTMENT}, "{1}{W}");

        this.subtype.add(SubType.SAGA);

        // (As this Saga enters and after your draw step, add a lore counter. Sacrifice after IV.)
        SagaAbility sagaAbility = new SagaAbility(this, SagaChapter.CHAPTER_IV);

        // I -- Search your library for up to two basic Plains cards, exile them, then shuffle. You gain 2 life.
        sagaAbility.addChapterEffect(this, SagaChapter.CHAPTER_I, new RoadsGoEverEverOnSearchEffect(), new GainLifeEffect(2));

        // II, III -- Put a card exiled with this Saga into its owner's hand.
        sagaAbility.addChapterEffect(this, SagaChapter.CHAPTER_II, SagaChapter.CHAPTER_III, new RoadsGoEverEverOnReturnEffect());

        // IV -- Whenever you attack this turn, target creature you control gets +1/+1 until end of turn for each Plains you control.
        sagaAbility.addChapterEffect(this, SagaChapter.CHAPTER_IV, new CreateDelayedTriggeredAbilityEffect(
                new RoadsGoEverEverOnDelayedTriggeredAbility()
        ));

        this.addAbility(sagaAbility);
    }

    private RoadsGoEverEverOn(final RoadsGoEverEverOn card) {
        super(card);
    }

    @Override
    public RoadsGoEverEverOn copy() {
        return new RoadsGoEverEverOn(this);
    }
}

class RoadsGoEverEverOnSearchEffect extends OneShotEffect {

    private static final FilterCard filter = new FilterCard("basic Plains cards");

    static {
        filter.add(SuperType.BASIC.getPredicate());
        filter.add(SubType.PLAINS.getPredicate());
    }

    RoadsGoEverEverOnSearchEffect() {
        super(Outcome.Benefit);
        staticText = "search your library for up to two basic Plains cards, exile them, then shuffle";
    }

    private RoadsGoEverEverOnSearchEffect(final RoadsGoEverEverOnSearchEffect effect) {
        super(effect);
    }

    @Override
    public RoadsGoEverEverOnSearchEffect copy() {
        return new RoadsGoEverEverOnSearchEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        if (controller == null) {
            return false;
        }
        TargetCardInLibrary target = new TargetCardInLibrary(0, 2, filter);
        controller.searchLibrary(target, source, game);
        Cards cards = new CardsImpl(target.getTargets());
        if (!cards.isEmpty()) {
            controller.moveCardsToExile(cards.getCards(game), source, game, true,
                    CardUtil.getExileZoneId(game, source), CardUtil.getSourceName(game, source));
        }
        controller.shuffleLibrary(source, game);
        return true;
    }
}

class RoadsGoEverEverOnReturnEffect extends OneShotEffect {

    RoadsGoEverEverOnReturnEffect() {
        super(Outcome.ReturnToHand);
        staticText = "put a card exiled with this Saga into its owner's hand";
    }

    private RoadsGoEverEverOnReturnEffect(final RoadsGoEverEverOnReturnEffect effect) {
        super(effect);
    }

    @Override
    public RoadsGoEverEverOnReturnEffect copy() {
        return new RoadsGoEverEverOnReturnEffect(this);
    }

    @Override
    public boolean apply(Game game, Ability source) {
        Player controller = game.getPlayer(source.getControllerId());
        ExileZone exile = game.getExile().getExileZone(CardUtil.getExileZoneId(game, source));
        if (controller == null || exile == null || exile.isEmpty()) {
            return false;
        }
        TargetCard target = new TargetCard(Zone.EXILED, new FilterCard("card exiled with this Saga"));
        target.withNotTarget(true);
        controller.choose(Outcome.ReturnToHand, exile, target, source, game);
        Card card = game.getCard(target.getFirstTarget());
        if (card == null) {
            return false;
        }
        return controller.moveCards(card, Zone.HAND, source, game, false, false, true, null);
    }
}

class RoadsGoEverEverOnDelayedTriggeredAbility extends DelayedTriggeredAbility {

    private static final FilterControlledPermanent filter = new FilterControlledPermanent(SubType.PLAINS, "Plains you control");

    RoadsGoEverEverOnDelayedTriggeredAbility() {
        super(new BoostTargetEffect(
                new PermanentsOnBattlefieldCount(filter), new PermanentsOnBattlefieldCount(filter), Duration.EndOfTurn
        ).setText("target creature you control gets +1/+1 until end of turn for each Plains you control"),
                Duration.EndOfTurn, false, false);
        this.addTarget(new TargetControlledCreaturePermanent());
        setTriggerPhrase("Whenever you attack this turn, ");
    }

    private RoadsGoEverEverOnDelayedTriggeredAbility(final RoadsGoEverEverOnDelayedTriggeredAbility ability) {
        super(ability);
    }

    @Override
    public RoadsGoEverEverOnDelayedTriggeredAbility copy() {
        return new RoadsGoEverEverOnDelayedTriggeredAbility(this);
    }

    @Override
    public boolean checkEventType(GameEvent event, Game game) {
        return event.getType() == GameEvent.EventType.DECLARED_ATTACKERS;
    }

    @Override
    public boolean checkTrigger(GameEvent event, Game game) {
        return isControlledBy(game.getCombat().getAttackingPlayerId())
                && !game.getCombat().getAttackers().isEmpty();
    }
}
